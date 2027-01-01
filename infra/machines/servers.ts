import { createHash } from "node:crypto";
import {
  CreateSnapshotCommand,
  DeleteSnapshotCommand,
  DeleteVolumeCommand,
  DescribeNetworkInterfacesCommand,
  DescribeSubnetsCommand,
  EC2Client,
  paginateDescribeSnapshots,
  paginateDescribeVolumes,
  type Snapshot,
  type Volume,
} from "@aws-sdk/client-ec2";
import {
  DeleteTaskDefinitionsCommand,
  DeregisterTaskDefinitionCommand,
  DescribeTasksCommand,
  ECSClient,
  paginateListTasks,
  RegisterTaskDefinitionCommand,
  RunTaskCommand,
  StopTaskCommand,
  type ContainerDefinition,
  type Task,
} from "@aws-sdk/client-ecs";
import {
  machineTags,
  serverDiskGiB,
  serverMemoryGiB,
  serverPaths,
  serverPort,
  type ObservedServer,
  type ServersReply,
  type ServersRequest,
  type TaskTimes,
  type WantedServer,
} from "@anvil/protocol";
import { addressFor, forgetAddress, keepOnlyAddresses, pointAddress, readAddresses } from "./addresses";
import { serverScript } from "./boot-script";
import { containerFor, imageOf, tendContainers } from "./containers";
import { idleLimit } from "./policy";
import { settings } from "./settings";
import { tellBackend } from "./backend";

const ecs = new ECSClient();
const ec2 = new EC2Client();

const DISK = "disk";
const DISK_PATH = "/disk";
const FILESYSTEM = "xfs";
// Fargate cannot attach a disk in this zone, whose name is another one in each account.
const NO_DISKS = "use1-az3";
const DESCRIBED_AT_ONCE = 100;

const mounted = { mountPoints: [{ sourceVolume: DISK, containerPath: DISK_PATH }], essential: true };

// Next to the server, on the same localhost. Their data is on the disk, and what they say is not kept, because it can have
// what no log should.
const SERVICES: Partial<Record<WantedServer["services"][number], ContainerDefinition>> = {
  postgres: {
    ...mounted,
    name: "postgres",
    image: "public.ecr.aws/docker/library/postgres:17",
    command: ["postgres", "-c", "listen_addresses=127.0.0.1"],
    environment: [
      { name: "POSTGRES_HOST_AUTH_METHOD", value: "trust" },
      { name: "PGDATA", value: `${DISK_PATH}/postgres` },
    ],
    healthCheck: { command: ["CMD-SHELL", "pg_isready -h 127.0.0.1 -U postgres"], interval: 5, retries: 10, startPeriod: 60 },
  },
  redis: {
    ...mounted,
    name: "redis",
    image: "public.ecr.aws/docker/library/redis:6",
    command: ["sh", "-c", `mkdir -p ${DISK_PATH}/redis && exec redis-server --bind 127.0.0.1 --dir ${DISK_PATH}/redis`],
    healthCheck: { command: ["CMD-SHELL", "redis-cli ping"], interval: 5, retries: 10, startPeriod: 30 },
  },
};

const tagOf = ({ Tags = [] }: Volume | Snapshot, name: string) => Tags.find(({ Key }) => Key === name)?.Value;
// A tag does not take every name that a branch can have.
const hashOf = (branch: string) => createHash("sha256").update(branch).digest("hex").slice(0, 32);

const familyOf = (project: string) => `anvil-dev-${project}`;
// The tags of a task that ended may be gone, and this stays.
const startedBy = ({ project, run }: Pick<WantedServer, "project" | "run">) => `${project}/${run}`;
const projectOf = (task: Task) => task.startedBy!.split("/")[0]!;
const isOn = ({ lastStatus }: Task) => lastStatus !== "STOPPED";

async function listTasks(desiredStatus: "RUNNING" | "STOPPED") {
  const arns: string[] = [];
  for await (const { taskArns = [] } of paginateListTasks({ client: ecs }, { cluster: settings.cluster, desiredStatus })) arns.push(...taskArns);
  const tasks: Task[] = [];
  for (let at = 0; at < arns.length; at += DESCRIBED_AT_ONCE) {
    const found = await ecs.send(new DescribeTasksCommand({ cluster: settings.cluster, tasks: arns.slice(at, at + DESCRIBED_AT_ONCE), include: ["TAGS"] }));
    tasks.push(...(found.tasks ?? []));
  }
  return tasks.filter((task) => /^[0-9a-f-]{36}\/\d+$/.test(task.startedBy ?? ""));
}

const tasksOf = async (project: string) => (await listTasks("RUNNING")).filter((task) => projectOf(task) === project);

async function listVolumes() {
  const found: Volume[] = [];
  const Filters = [{ Name: "tag-key", Values: [machineTags.server] }, { Name: "status", Values: ["available"] }];
  for await (const { Volumes = [] } of paginateDescribeVolumes({ client: ec2 }, { Filters })) found.push(...Volumes);
  return found;
}

// Newest first.
async function listSnapshots(project?: string) {
  const found: Snapshot[] = [];
  const Filters = [project ? { Name: `tag:${machineTags.server}`, Values: [project] } : { Name: "tag-key", Values: [machineTags.server] }];
  for await (const { Snapshots = [] } of paginateDescribeSnapshots({ client: ec2 }, { OwnerIds: ["self"], Filters })) found.push(...Snapshots);
  return found.sort((a, b) => b.StartTime!.getTime() - a.StartTime!.getTime());
}

const offLimit = 4 * 60 * 60_000;
const isFresh = ({ StartTime }: Snapshot, now: number) => now - StartTime!.getTime() < offLimit;

async function subnetsWithDisks() {
  const { Subnets = [] } = await ec2.send(new DescribeSubnetsCommand({ SubnetIds: (process.env.SUBNETS ?? "").split(",") }));
  return Subnets.filter(({ AvailabilityZoneId }) => AvailabilityZoneId !== NO_DISKS).map(({ SubnetId }) => SubnetId!);
}

const stop = (task: Task, reason: string) => ecs.send(new StopTaskCommand({ cluster: settings.cluster, task: task.taskArn, reason }));

async function define({ project, cpu, services, boot }: WantedServer, container: string) {
  const beside = services.flatMap((name) => SERVICES[name] ?? []);
  const { taskDefinition } = await ecs.send(
    new RegisterTaskDefinitionCommand({
      family: familyOf(project),
      requiresCompatibilities: ["FARGATE"],
      networkMode: "awsvpc",
      cpu: String(cpu * 1024),
      memory: String(serverMemoryGiB(cpu) * 1024),
      runtimePlatform: { cpuArchitecture: "ARM64", operatingSystemFamily: "LINUX" },
      executionRoleArn: settings.executionRole,
      volumes: [{ name: DISK, configuredAtLaunch: true }],
      containerDefinitions: [
        {
          ...mounted,
          name: "server",
          image: imageOf(container),
          command: ["/bin/bash", "-c", serverScript(boot)],
          environment: [
            { name: "ANVIL_BOOT", value: JSON.stringify({ url: boot.url, code: boot.code, setup: boot.setup }) },
            { name: "ANVIL_DISK", value: DISK_PATH },
            { name: "ANVIL_IDLE_MS", value: String(idleLimit) },
          ],
          portMappings: [{ containerPort: serverPort }],
          linuxParameters: { initProcessEnabled: true },
          dependsOn: beside.map(({ name }) => ({ containerName: name, condition: "HEALTHY" })),
          healthCheck: {
            command: ["CMD-SHELL", `curl -fsS -o /dev/null http://127.0.0.1:${serverPort}${serverPaths.health} || exit 1`],
            interval: 30,
            retries: 3,
            startPeriod: 120,
          },
          logConfiguration: {
            logDriver: "awslogs",
            options: { "awslogs-group": settings.logGroup, "awslogs-region": process.env.AWS_REGION!, "awslogs-stream-prefix": project },
          },
        },
        ...beside,
      ],
    }),
  );
  return taskDefinition!.taskDefinitionArn!;
}

// It has the code that starts the server, so it does not stay. The task goes on without it.
async function forgetDefinition(taskDefinition: string) {
  await ecs.send(new DeregisterTaskDefinitionCommand({ taskDefinition }));
  await ecs.send(new DeleteTaskDefinitionsCommand({ taskDefinitions: [taskDefinition] }));
}

async function startServer(wanted: WantedServer): Promise<ServersReply> {
  const { project, owner, branch } = wanted;
  const [{ container, ready }, address] = await Promise.all([containerFor(wanted), addressFor(project, owner)]);
  if (!ready) return { ok: true, outcome: "building", container, ...address };
  const started = (task: Task): ServersReply => ({ ok: true, outcome: "started", container, task: task.taskArn!, ...address });

  const running = await tasksOf(project);
  const same = running.find((task) => task.startedBy === startedBy(wanted));
  if (same) return started(same);
  await Promise.all(running.map((task) => stop(task, "Another start replaces it")));

  // Only one that is ready can be used. Without it the server gets its code again, as on a first start.
  const kept = (await listSnapshots(project)).find(
    (snapshot) => snapshot.State === "completed" && isFresh(snapshot, Date.now()) && tagOf(snapshot, machineTags.branch) === hashOf(branch),
  );
  const tags = { [machineTags.managed]: "true", [machineTags.server]: project, [machineTags.owner]: owner, [machineTags.branch]: hashOf(branch) };
  const definition = await define(wanted, container);
  try {
    const { tasks = [], failures = [] } = await ecs.send(
      new RunTaskCommand({
        cluster: settings.cluster,
        launchType: "FARGATE",
        taskDefinition: definition,
        startedBy: startedBy(wanted),
        clientToken: hashOf(startedBy(wanted)),
        networkConfiguration: {
          awsvpcConfiguration: { subnets: await subnetsWithDisks(), securityGroups: [settings.securityGroup], assignPublicIp: "ENABLED" },
        },
        tags: Object.entries(tags).map(([key, value]) => ({ key, value })),
        volumeConfigurations: [
          {
            name: DISK,
            managedEBSVolume: {
              roleArn: settings.diskRole,
              encrypted: true,
              volumeType: "gp3",
              sizeInGiB: serverDiskGiB,
              filesystemType: FILESYSTEM,
              snapshotId: kept?.SnapshotId,
              terminationPolicy: { deleteOnTermination: false },
              tagSpecifications: [{ resourceType: "volume", tags: Object.entries(tags).map(([key, value]) => ({ key, value })) }],
            },
          },
        ],
      }),
    );
    const [task] = tasks;
    return task ? started(task) : { ok: false, message: `AWS did not start the server: ${failures[0]?.reason ?? "no reason"}` };
  } finally {
    await forgetDefinition(definition).catch((error: unknown) => console.error("A task definition stays", error instanceof Error ? error.name : "unknown"));
  }
}

const WATCH_FOR = 50_000;
const WATCH_EVERY = 1_500;

const timesOf = (task: Task): TaskTimes => {
  const said = (time: Date | undefined) => time?.toISOString() ?? null;
  return {
    status: task.lastStatus ?? "PROVISIONING",
    created_at: said(task.createdAt),
    pull_started_at: said(task.pullStartedAt),
    pull_stopped_at: said(task.pullStoppedAt),
    started_at: said(task.startedAt),
    stopped_at: said(task.stoppedAt),
    reason: task.stoppedReason ?? null,
  };
};

async function watchServer(arn: string, known: TaskTimes | null): Promise<ServersReply> {
  const same = (times: TaskTimes) => known !== null && (Object.keys(times) as (keyof TaskTimes)[]).every((key) => times[key] === known[key]);
  for (const until = Date.now() + WATCH_FOR; ; ) {
    const { tasks = [] } = await ecs.send(new DescribeTasksCommand({ cluster: settings.cluster, tasks: [arn] }));
    const times = tasks[0] ? timesOf(tasks[0]) : null;
    if ((times && !same(times)) || Date.now() >= until) return { ok: true, outcome: "watched", times };
    await new Promise((resolve) => setTimeout(resolve, WATCH_EVERY));
  }
}

async function routeServer(project: string): Promise<ServersReply> {
  const [task] = await tasksOf(project);
  const id = task?.attachments?.flatMap(({ details = [] }) => details).find(({ name }) => name === "networkInterfaceId")?.value;
  if (!id) return { ok: false, message: "The server has no address in the network yet" };
  const { NetworkInterfaces = [] } = await ec2.send(new DescribeNetworkInterfacesCommand({ NetworkInterfaceIds: [id] }));
  const host = NetworkInterfaces[0]?.Association?.PublicDnsName;
  if (!host) return { ok: false, message: "The server has no public address yet" };
  await pointAddress(project, host);
  return { ok: true, outcome: "routed" };
}

async function stopServer(project: string, owner: string): Promise<ServersReply> {
  const tasks = await tasksOf(project);
  if (tasks.some(({ tags = [] }) => tags.find(({ key }) => key === machineTags.owner)?.value !== owner)) {
    return { ok: false, message: "There is no such dev server." };
  }
  await Promise.all([forgetAddress(project), ...tasks.map((task) => stop(task, "anvil stopped it"))]);
  return { ok: true, outcome: "stopped", tasks: tasks.length };
}

export async function answerServers(request: ServersRequest): Promise<ServersReply> {
  try {
    switch (request.action) {
      case "start-server":
        return await startServer(request.server);
      case "route-server":
        return await routeServer(request.project);
      case "stop-server":
        return await stopServer(request.project, request.owner);
      case "watch-server":
        return await watchServer(request.task, request.known);
    }
  } catch (error) {
    const name = error instanceof Error ? error.name : "unknown";
    console.error(JSON.stringify({ action: request.action, error: name, message: error instanceof Error ? error.message : null }));
    return { ok: false, message: `AWS refused the dev server: ${name}` };
  }
}

const observed = (task: Task): ObservedServer => ({
  project: projectOf(task),
  run: Number(task.startedBy!.split("/")[1]),
  on: isOn(task),
  // AWS charges from here on.
  started_at: (task.pullStartedAt ?? task.createdAt!).toISOString(),
  stopped_at: isOn(task) ? null : (task.stoppedAt ?? task.stoppingAt ?? new Date()).toISOString(),
  reason: isOn(task) ? null : (task.stoppedReason ?? null),
});

// Kept while this function stays warm, so that the website only hears of what changed.
let told = "";

async function tellServers(tasks: Task[]) {
  const on = tasks.filter(isOn);
  const addresses = on.length ? await readAddresses() : () => ({});
  const servers = tasks.map((task) => ({ ...observed(task), ...(isOn(task) ? addresses(projectOf(task)) : {}) }));
  const now = JSON.stringify(servers);
  if (!servers.length || now === told) return;
  await keepOnlyAddresses(on.map(projectOf));
  await tellBackend({ kind: "servers", servers });
  told = now;
}

// The disk of a server that is off becomes a snapshot, because Fargate only attaches new disks. A snapshot goes when a newer
// one is ready or its time is over, like the disk of a machine.
async function tendDisks(volumes: Volume[], tasks: Task[], now: number, report: Report) {
  const snapshots = await listSnapshots();
  const on = tasks.filter(isOn);
  // The disk of a server that starts has a moment in which nothing uses it yet.
  const isNew = (volume: Volume) =>
    on.some((task) => projectOf(task) === tagOf(volume, machineTags.server) && volume.CreateTime! >= task.createdAt!);
  await Promise.all(
    volumes
      .filter((volume) => !isNew(volume))
      .map(async ({ VolumeId, Tags = [] }) => {
        const snapshot = snapshots.find((item) => item.VolumeId === VolumeId);
        if (!snapshot) {
          const kept: string[] = [machineTags.managed, machineTags.server, machineTags.owner, machineTags.branch];
          await ec2.send(
            new CreateSnapshotCommand({
              VolumeId,
              Description: "The disk of a dev server of anvil that is off",
              TagSpecifications: [{ ResourceType: "snapshot", Tags: Tags.filter(({ Key }) => kept.includes(Key!)) }],
            }),
          );
        } else if (snapshot.State === "completed") {
          await ec2.send(new DeleteVolumeCommand({ VolumeId }));
        } else if (snapshot.State === "error") {
          await ec2.send(new DeleteSnapshotCommand({ SnapshotId: snapshot.SnapshotId }));
        }
      })
      .map((work) => work.catch(report("disk of a dev server"))),
  );
  const latest = new Map<string, Snapshot>();
  for (const snapshot of snapshots.filter(({ State }) => State === "completed")) {
    const project = tagOf(snapshot, machineTags.server)!;
    if (!latest.has(project)) latest.set(project, snapshot);
  }
  await Promise.all(
    snapshots
      .filter((snapshot) => snapshot.State === "completed" && (!isFresh(snapshot, now) || latest.get(tagOf(snapshot, machineTags.server)!) !== snapshot))
      .map(({ SnapshotId }) => ec2.send(new DeleteSnapshotCommand({ SnapshotId })).catch(report("snapshot of a dev server"))),
  );
}

type Report = (what: string) => (error: unknown) => void;

// Says what went wrong. The next minute tries it again.
export async function tendServers(now: number) {
  const problems: string[] = [];
  const report: Report = (what) => (error) => {
    problems.push(`${what}: ${error instanceof Error ? error.message : "unknown"}`);
  };
  const tend = async () => {
    // The disks first: one of a server that starts right now is seen with its task.
    const volumes = await listVolumes();
    const tasks = (await Promise.all([listTasks("RUNNING"), listTasks("STOPPED")])).flat();
    // A server without anything to do ends by itself. One that does not answer any more cannot.
    const stuck = tasks.filter((task) => isOn(task) && task.healthStatus === "UNHEALTHY");
    await Promise.all(stuck.map((task) => stop(task, "It did not answer any more").catch(report("dev server"))));
    await Promise.all([tellServers(tasks).catch(report("dev servers")), tendDisks(volumes, tasks, now, report)]);
  };
  await Promise.all([tend().catch(report("dev servers")), tendContainers(now, report).catch(report("containers"))]);
  return problems;
}
