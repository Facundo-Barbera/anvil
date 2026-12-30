import { createHash } from "node:crypto";
import {
  CreateTagsCommand,
  DeleteTagsCommand,
  EC2Client,
  DescribeImagesCommand,
  ModifyInstanceAttributeCommand,
  paginateDescribeInstances,
  RunInstancesCommand,
  StartInstancesCommand,
  StopInstancesCommand,
  TerminateInstancesCommand,
  waitUntilInstanceStopped,
  type Instance,
} from "@aws-sdk/client-ec2";
import { machineTags, type Boot, type ObservedMachine, type RunsOn } from "@anvil/protocol";
import { userData } from "./boot-script";

const ec2 = new EC2Client();
const templates = JSON.parse(process.env.TEMPLATES ?? "{}") as Record<RunsOn, string>;
const subnets = (process.env.SUBNETS ?? "").split(",").filter(Boolean);

const STATES = { pending: "starting", running: "running", stopping: "stopping", stopped: "stopped" } as const;
const CLEANUP_TAGS = [machineTags.idleSince, machineTags.savedTurn, machineTags.stoppedAt, machineTags.saveAttempts];

export type Tags = Partial<Record<string, string>>;
export type Machine = ObservedMachine & { tags: Tags };

const toTags = (tags: Tags) => Object.entries(tags).map(([Key, Value]) => ({ Key, Value }));

function read(instance: Instance): Machine {
  const tags = Object.fromEntries((instance.Tags ?? []).map(({ Key, Value }) => [Key, Value])) as Tags;
  return {
    id: instance.InstanceId!,
    thread_id: tags[machineTags.thread] ?? null,
    runs_on: tags[machineTags.runsOn] ?? null,
    state: STATES[instance.State!.Name as keyof typeof STATES],
    started_at: instance.LaunchTime!.toISOString(),
    tags,
  };
}

export async function list(threadId?: string) {
  const machines: Machine[] = [];
  const pages = paginateDescribeInstances(
    { client: ec2 },
    {
      Filters: [
        { Name: `tag:${machineTags.managed}`, Values: ["true"] },
        { Name: "instance-state-name", Values: Object.keys(STATES) },
        ...(threadId ? [{ Name: `tag:${machineTags.thread}`, Values: [threadId] }] : []),
      ],
    },
  );
  for await (const { Reservations } of pages) {
    machines.push(...(Reservations ?? []).flatMap(({ Instances }) => Instances ?? []).map(read));
  }
  return machines.sort((a, b) => b.started_at.localeCompare(a.started_at));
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

export async function launch(threadId: string, runsOn: RunsOn, boot: Boot) {
  const script = userData(boot);
  const image = await latestImage(runsOn);
  const tags = toTags({
    [machineTags.managed]: "true",
    [machineTags.thread]: threadId,
    [machineTags.runsOn]: runsOn,
  });
  for (const [index, subnet] of subnets.entries()) {
    try {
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
          ],
        }),
      );
      return read(Instances![0]!);
    } catch (error) {
      const full = error instanceof Error && error.name === "InsufficientInstanceCapacity";
      if (!full || index === subnets.length - 1) throw error;
    }
  }
  throw new Error("No subnets are configured for machines");
}

export async function start(id: string, boot: Boot) {
  await ec2.send(
    new ModifyInstanceAttributeCommand({ InstanceId: id, UserData: { Value: Buffer.from(userData(boot)) } }),
  );
  await ec2.send(new StartInstancesCommand({ InstanceIds: [id] }));
}

export const hasStopped = (id: string) =>
  waitUntilInstanceStopped({ client: ec2, minDelay: 1, maxDelay: 2, maxWaitTime: 40 }, { InstanceIds: [id] })
    .then(() => true, () => false);

export const stop = (id: string) => ec2.send(new StopInstancesCommand({ InstanceIds: [id] }));

export const destroy = (id: string) => ec2.send(new TerminateInstancesCommand({ InstanceIds: [id] }));

export const tag = (id: string, tags: Tags) =>
  ec2.send(new CreateTagsCommand({ Resources: [id], Tags: toTags(tags) }));

// AWS refuses to delete tags when the machine has none of them, because then no tag key matches the policy.
export async function forgetCleanup({ id, tags }: Machine) {
  const present = CLEANUP_TAGS.filter((key) => key in tags);
  if (!present.length) return;
  await ec2.send(new DeleteTagsCommand({ Resources: [id], Tags: present.map((Key) => ({ Key })) }));
}
