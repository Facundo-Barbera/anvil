import { createHash } from "node:crypto";
import {
  CreateImageCommand,
  CreateTagsCommand,
  DeleteTagsCommand,
  DeregisterImageCommand,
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
  type Filter,
  type Image,
  type Instance,
} from "@aws-sdk/client-ec2";
import {
  computeTypes,
  kernelLines,
  machineTags,
  type Boot,
  type EndedMachine,
  type LossEvidence,
  type MachineStanding,
  type ObservedMachine,
  type RunsOn,
  type WantedTemplate,
} from "@anvil/protocol";
import { bootScript, buildScript, userData } from "./boot-script";
import { isOneZone, noRoomIn } from "./room";

const ec2 = new EC2Client();
// The launch templates of the machines of threads, of the one that builds the image of an environment and of the one that
// makes a container for dev servers.
const templates = JSON.parse(process.env.TEMPLATES ?? "{}") as Record<RunsOn | "builder" | "container", string>;
const subnets = (process.env.SUBNETS ?? "").split(",").filter(Boolean);

// Production and the rehearsal look at the same account, and each one ends machines that it does not know. So each only sees its own.
export const stage = process.env.STAGE;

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

async function find(states: string[], ...filters: Filter[]) {
  const instances: Instance[] = [];
  const pages = paginateDescribeInstances(
    { client: ec2 },
    {
      Filters: [
        { Name: `tag:${machineTags.managed}`, Values: ["true"] },
        { Name: "instance-state-name", Values: states },
        ...filters,
      ],
    },
  );
  for await (const { Reservations } of pages) {
    instances.push(...(Reservations ?? []).flatMap(({ Instances }) => Instances ?? []));
  }
  return instances.filter((instance) => tagsOf(instance)[machineTags.stage] === stage);
}

const isBuilder = (instance: Instance) => machineTags.environment in tagsOf(instance) || machineTags.container in tagsOf(instance);

// The machines of threads.
export async function list(threadId?: string) {
  const ofThread = threadId ? [{ Name: `tag:${machineTags.thread}`, Values: [threadId] }] : [];
  const machines = (await find(Object.keys(STATES), ...ofThread)).filter((instance) => !isBuilder(instance)).map(read);
  return machines.sort((a, b) => b.started_at.localeCompare(a.started_at));
}

export const listBuilders = async (kind: string) => (await find(Object.keys(STATES), { Name: "tag-key", Values: [kind] })).map(read);

// Also one that ended in the last hour, so that a template that fails is not tried again by every thread.
const hadBuilder = async (environment: string) =>
  (await find([...Object.keys(STATES), ...ENDED], { Name: `tag:${machineTags.environment}`, Values: [environment] })).length > 0;

// EC2 shows a machine for about an hour after its end.
export const listEnded = async () =>
  (await find(ENDED)).filter((instance) => !isBuilder(instance)).map((instance): EndedMachine => ({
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

const known = async <T>(id: string, what: string, work: Promise<T>) =>
  work.catch((error: unknown) => {
    console.error(`The ${what} of ${id} could not be read`, error instanceof Error ? error.name : "unknown");
    return null;
  });

async function standingOf(id: string): Promise<MachineStanding> {
  const [described, status] = await Promise.all([
    known(id, "state", ec2.send(new DescribeInstancesCommand({ InstanceIds: [id] }))),
    known(id, "checks", ec2.send(new DescribeInstanceStatusCommand({ InstanceIds: [id], IncludeAllInstances: true }))),
  ]);
  const instance = described?.Reservations?.[0]?.Instances?.[0];
  const checks = status?.InstanceStatuses?.[0];
  return {
    state: instance?.State?.Name ?? null,
    reason: instance ? endOf(instance).reason : null,
    host_check: checks?.SystemStatus?.Status ?? null,
    system_check: checks?.InstanceStatus?.Status ?? null,
  };
}

export async function examine(id: string): Promise<LossEvidence> {
  const [standing, output] = await Promise.all([standingOf(id), known(id, "console", consoleOf(id))]);
  return { ...standing, console: output };
}

const WATCH_FOR = 50_000;
const WATCH_EVERY = 1_500;

// How a start went. EC2 may not know a machine yet that it just accepted, and for a moment can still say that one it starts
// again is off, with the reason of back then. So off only counts once this start was seen, or if it is all EC2 ever says.
export async function watch(id: string) {
  let begun = false;
  for (const until = Date.now() + WATCH_FOR; ; ) {
    const standing = await standingOf(id);
    const { state } = standing;
    begun ||= state === "pending";
    const unsure = state === null || state === "pending" || (!begun && (state === "stopping" || state === "stopped"));
    if (!unsure || Date.now() >= until) return standing;
    await new Promise((resolve) => setTimeout(resolve, WATCH_EVERY));
  }
}

// Newest first.
export async function listImages(...filters: Filter[]) {
  const { Images = [] } = await ec2.send(
    new DescribeImagesCommand({
      Owners: ["self"],
      Filters: [{ Name: `tag:${machineTags.managed}`, Values: ["true"] }, ...filters],
    }),
  );
  return Images.sort((a, b) => b.CreationDate!.localeCompare(a.CreationDate!));
}

export const tagOf = ({ Tags = [] }: Image, name: string) => Tags.find(({ Key }) => Key === name)?.Value;

// Without an image the machine starts from the one in the template and installs everything itself.
async function baseImage() {
  try {
    const [newest] = await listImages(
      { Name: "tag-key", Values: [machineTags.base] },
      { Name: "state", Values: ["available"] },
    );
    return newest;
  } catch (error) {
    console.error("The images could not be listed", error instanceof Error ? error.name : "unknown");
    return undefined;
  }
}

// What the image of an environment is found by. A base image that has something else installed changes it, and one that
// only has another worker does not. Null for a base image from before it said what it has.
function environmentOf({ key }: WantedTemplate, base: Image | undefined) {
  const installed = base && tagOf(base, machineTags.base);
  return installed ? `${key}-${installed}` : null;
}

// A rehearsal fails right where AWS would refuse, with the name AWS would give the error.
function rehearse(name: string | null) {
  if (name) throw Object.assign(new Error("Rehearsed"), { name });
}

type Run = { templateId: string; image: string | undefined; script: string; tags: Tags; token: string };

// In the first subnet whose zone has room.
async function run({ templateId, image, script, tags, token }: Run, rehearsedError: string | null = null) {
  const Tags = toTags({ [machineTags.managed]: "true", ...(stage && { [machineTags.stage]: stage }), ...tags });
  for (const [index, subnet] of subnets.entries()) {
    try {
      rehearse(rehearsedError);
      const { Instances } = await ec2.send(
        new RunInstancesCommand({
          LaunchTemplate: { LaunchTemplateId: templateId, Version: "$Latest" },
          ImageId: image,
          SubnetId: subnet,
          MinCount: 1,
          MaxCount: 1,
          ClientToken: createHash("sha256").update(`${subnet}\n${token}`).digest("hex"),
          UserData: Buffer.from(script).toString("base64"),
          TagSpecifications: [
            { ResourceType: "instance", Tags },
            { ResourceType: "volume", Tags },
            // AWS charges the public address to it.
            { ResourceType: "network-interface", Tags },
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

// Starts from the image of its environment if there is one. If not, the worker applies the template itself, and the
// answer says which image is missing.
export async function launch(
  threadId: string,
  runsOn: RunsOn,
  boot: Boot,
  rehearsedError: string | null,
  template: WantedTemplate | null,
  ownerId: string | undefined,
) {
  const script = userData(bootScript(boot));
  const base = await baseImage();
  const environment = template && environmentOf(template, base);
  const images = environment
    ? await listImages(
        { Name: `tag:${machineTags.environment}`, Values: [environment] },
        // The builder has the smallest disk. An image from when that one was larger does not fit, so it counts as missing.
        { Name: "block-device-mapping.volume-size", Values: [String(computeTypes["ec2-small"].diskGiB)] },
      ).catch(() => null)
    : null;
  const ready = images?.find(({ State }) => State === "available");
  const machine = await run(
    {
      templateId: templates[runsOn],
      image: (ready ?? base)?.ImageId,
      script,
      token: script,
      tags: { [machineTags.thread]: threadId, [machineTags.runsOn]: runsOn, ...(ownerId ? { [machineTags.owner]: ownerId } : {}) },
    },
    rehearsedError,
  );
  return { machine, missing: base && environment && images?.length === 0 ? { environment, base: base.ImageId! } : null };
}

// Null when another thread already started one. For an hour, EC2 refuses the same token with other links.
export async function startBuilder(template: WantedTemplate, { environment, base }: { environment: string; base: string }) {
  if (await hadBuilder(environment)) return null;
  try {
    return await run({
      templateId: templates.builder,
      image: base,
      script: userData(buildScript(template)),
      token: `${environment}\n${Math.floor(Date.now() / 3_600_000)}`,
      tags: { [machineTags.environment]: environment, [machineTags.repository]: template.repository },
    });
  } catch (error) {
    if (error instanceof Error && error.name === "IdempotentParameterMismatch") return null;
    throw error;
  }
}

export async function baseOfContainers() {
  const base = await baseImage();
  const installed = base && tagOf(base, machineTags.base);
  if (!installed) throw new Error("There is no machine image that could make the container yet");
  return { image: base.ImageId!, installed };
}

// One at a time for each container.
export async function startContainerBuilder(container: string, image: string, script: string) {
  if ((await find(Object.keys(STATES), { Name: `tag:${machineTags.container}`, Values: [container] })).length) return;
  await run({
    templateId: templates.container,
    image,
    script: userData(script),
    token: `${container}\n${Math.floor(Date.now() / 60_000)}`,
    tags: { [machineTags.container]: container },
  }).catch((error: unknown) => {
    // Somebody else started it in the same minute, with other links.
    if (!(error instanceof Error) || error.name !== "IdempotentParameterMismatch") throw error;
  });
}

// The name belongs to the machine, so a second call for the same one is refused and makes no second image.
export const imageName = (builder: string) => `anvil-environment-${builder}`;

export async function createImage({ id, tags }: Machine) {
  const Tags = toTags({
    [machineTags.managed]: "true",
    [machineTags.environment]: tags[machineTags.environment],
    [machineTags.repository]: tags[machineTags.repository],
  });
  await ec2.send(
    new CreateImageCommand({
      InstanceId: id,
      Name: imageName(id),
      TagSpecifications: [
        { ResourceType: "image", Tags },
        { ResourceType: "snapshot", Tags },
      ],
    }),
  );
}

export const deleteImage = ({ ImageId }: Image) =>
  ec2.send(new DeregisterImageCommand({ ImageId, DeleteAssociatedSnapshots: true }));

export async function start(id: string, boot: Boot, rehearsedError: string | null = null) {
  rehearse(rehearsedError);
  await ec2.send(
    new ModifyInstanceAttributeCommand({ InstanceId: id, UserData: { Value: Buffer.from(userData(bootScript(boot))) } }),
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
