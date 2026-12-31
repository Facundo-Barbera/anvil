import { createHash } from "node:crypto";
import {
  CreateTagsCommand,
  DeleteTagsCommand,
  EC2Client,
  DescribeImagesCommand,
  DescribeInstancesCommand,
  DescribeInstanceStatusCommand,
  GetConsoleOutputCommand,
  ModifyInstanceAttributeCommand,
  paginateDescribeInstances,
  RunInstancesCommand,
  StartInstancesCommand,
  StopInstancesCommand,
  TerminateInstancesCommand,
  waitUntilInstanceRunning,
  waitUntilInstanceStopped,
  type Instance,
} from "@aws-sdk/client-ec2";
import {
  kernelLines,
  machineTags,
  type Boot,
  type EndedMachine,
  type LossEvidence,
  type ObservedMachine,
  type RunsOn,
} from "@anvil/protocol";
import { userData } from "./boot-script";
import { isOneZone, noRoomIn } from "./room";

const ec2 = new EC2Client();
const templates = JSON.parse(process.env.TEMPLATES ?? "{}") as Record<RunsOn, string>;
const subnets = (process.env.SUBNETS ?? "").split(",").filter(Boolean);

const STATES = { pending: "starting", running: "running", stopping: "stopping", stopped: "stopped" } as const;
const ENDED = ["shutting-down", "terminated"];
const CLEANUP_TAGS = [
  machineTags.idleSince,
  machineTags.savedTurn,
  machineTags.stoppedAt,
  machineTags.saveAttempts,
  machineTags.saveRelease,
];

export type Tags = Partial<Record<string, string>>;
export type Machine = ObservedMachine & { tags: Tags };

const toTags = (tags: Tags) => Object.entries(tags).map(([Key, Value]) => ({ Key, Value }));

const tagsOf = (instance: Instance) =>
  Object.fromEntries((instance.Tags ?? []).map(({ Key, Value }) => [Key, Value])) as Tags;

// The code is like Client.VolumeLimitExceeded, and the message repeats it.
function endOf({ StateReason }: Instance) {
  const code = StateReason?.Code;
  return {
    reason: code ? (StateReason.Message?.startsWith(code) ? StateReason.Message : `${code}: ${StateReason.Message}`) : null,
    no_room: noRoomIn(code?.replace(/^(Client|Server)\./, "") ?? ""),
  };
}

function read(instance: Instance): Machine {
  const tags = tagsOf(instance);
  return {
    id: instance.InstanceId!,
    thread_id: tags[machineTags.thread] ?? null,
    runs_on: tags[machineTags.runsOn] ?? null,
    state: STATES[instance.State!.Name as keyof typeof STATES],
    started_at: instance.LaunchTime!.toISOString(),
    ...endOf(instance),
    tags,
  };
}

async function find(states: string[], threadId?: string) {
  const instances: Instance[] = [];
  const pages = paginateDescribeInstances(
    { client: ec2 },
    {
      Filters: [
        { Name: `tag:${machineTags.managed}`, Values: ["true"] },
        { Name: "instance-state-name", Values: states },
        ...(threadId ? [{ Name: `tag:${machineTags.thread}`, Values: [threadId] }] : []),
      ],
    },
  );
  for await (const { Reservations } of pages) {
    instances.push(...(Reservations ?? []).flatMap(({ Instances }) => Instances ?? []));
  }
  return instances;
}

export async function list(threadId?: string) {
  const machines = (await find(Object.keys(STATES), threadId)).map(read);
  return machines.sort((a, b) => b.started_at.localeCompare(a.started_at));
}

// EC2 shows a machine for about an hour after its end.
export const listEnded = async () =>
  (await find(ENDED)).map((instance): EndedMachine => ({
    id: instance.InstanceId!,
    thread_id: tagsOf(instance)[machineTags.thread] ?? null,
    ...endOf(instance),
  }));

async function consoleOf(id: string) {
  // Only a machine that is on has the latest output. For the others EC2 keeps the last one it stored.
  const { Output } = await ec2
    .send(new GetConsoleOutputCommand({ InstanceId: id, Latest: true }))
    .catch(() => ec2.send(new GetConsoleOutputCommand({ InstanceId: id })));
  return Output ? kernelLines(Buffer.from(Output, "base64").toString()) || null : null;
}

export async function examine(id: string): Promise<LossEvidence> {
  const known = async <T>(what: string, work: Promise<T>) =>
    work.catch((error: unknown) => {
      console.error(`The ${what} of ${id} could not be read`, error instanceof Error ? error.name : "unknown");
      return null;
    });
  const [described, status, output] = await Promise.all([
    known("state", ec2.send(new DescribeInstancesCommand({ InstanceIds: [id] }))),
    known("checks", ec2.send(new DescribeInstanceStatusCommand({ InstanceIds: [id], IncludeAllInstances: true }))),
    known("console", consoleOf(id)),
  ]);
  const instance = described?.Reservations?.[0]?.Instances?.[0];
  const checks = status?.InstanceStatuses?.[0];
  return {
    state: instance?.State?.Name ?? null,
    reason: instance ? endOf(instance).reason : null,
    host_check: checks?.SystemStatus?.Status ?? null,
    system_check: checks?.InstanceStatus?.Status ?? null,
    console: output,
  };
}

// Without an image the machine starts from the one in the template and installs everything itself.
async function latestImage(runsOn: RunsOn) {
  try {
    const { Images = [] } = await ec2.send(
      new DescribeImagesCommand({
        Owners: ["self"],
        Filters: [
          { Name: `tag:${machineTags.managed}`, Values: ["true"] },
          { Name: `tag:${machineTags.runsOn}`, Values: [runsOn] },
          { Name: "state", Values: ["available"] },
        ],
      }),
    );
    return Images.sort((a, b) => b.CreationDate!.localeCompare(a.CreationDate!))[0]?.ImageId;
  } catch (error) {
    console.error("The images could not be listed", error instanceof Error ? error.name : "unknown");
    return undefined;
  }
}

// A rehearsal fails right where AWS would refuse, with the name AWS would give the error.
function rehearse(name: string | null) {
  if (name) throw Object.assign(new Error("Rehearsed"), { name });
}

export async function launch(threadId: string, runsOn: RunsOn, boot: Boot, rehearsedError: string | null, ownerId: string | undefined) {
  const script = userData(boot);
  const image = await latestImage(runsOn);
  const tags = toTags({
    [machineTags.managed]: "true",
    [machineTags.thread]: threadId,
    [machineTags.runsOn]: runsOn,
    ...(ownerId ? { [machineTags.owner]: ownerId } : {}),
  });
  for (const [index, subnet] of subnets.entries()) {
    try {
      rehearse(rehearsedError);
      const { Instances } = await ec2.send(
        new RunInstancesCommand({
          LaunchTemplate: { LaunchTemplateId: templates[runsOn], Version: "$Latest" },
          ImageId: image,
          SubnetId: subnet,
          MinCount: 1,
          MaxCount: 1,
          ClientToken: createHash("sha256").update(`${subnet}\n${script}`).digest("hex"),
          UserData: Buffer.from(script).toString("base64"),
          TagSpecifications: [
            { ResourceType: "instance", Tags: tags },
            { ResourceType: "volume", Tags: tags },
            // AWS charges the public address to it.
            { ResourceType: "network-interface", Tags: tags },
          ],
        }),
      );
      return read(Instances![0]!);
    } catch (error) {
      if (!isOneZone(error) || index === subnets.length - 1) throw error;
    }
  }
  throw new Error("No subnets are configured for machines");
}

export async function start(id: string, boot: Boot, rehearsedError: string | null = null) {
  rehearse(rehearsedError);
  await ec2.send(
    new ModifyInstanceAttributeCommand({ InstanceId: id, UserData: { Value: Buffer.from(userData(boot)) } }),
  );
  await ec2.send(new StartInstancesCommand({ InstanceIds: [id] }));
}

const WAIT = { client: ec2, minDelay: 1, maxDelay: 2, maxWaitTime: 40 };

export const hasStopped = (id: string) =>
  waitUntilInstanceStopped(WAIT, { InstanceIds: [id] })
    .then(() => true, () => false);

// AWS refuses to stop a machine that is still starting. If it does not get to run, the stop itself says why.
export async function stop({ id, state }: Pick<Machine, "id" | "state">) {
  if (state === "starting") await waitUntilInstanceRunning(WAIT, { InstanceIds: [id] }).catch(() => {});
  await ec2.send(new StopInstancesCommand({ InstanceIds: [id] }));
}

export const destroy = (id: string) => ec2.send(new TerminateInstancesCommand({ InstanceIds: [id] }));

export const tag = (id: string, tags: Tags) =>
  ec2.send(new CreateTagsCommand({ Resources: [id], Tags: toTags(tags) }));

// AWS refuses to delete tags when the machine has none of them, because then no tag key matches the policy.
export async function forgetCleanup({ id, tags }: Machine) {
  const present = CLEANUP_TAGS.filter((key) => key in tags);
  if (!present.length) return;
  await ec2.send(new DeleteTagsCommand({ Resources: [id], Tags: present.map((Key) => ({ Key })) }));
}
