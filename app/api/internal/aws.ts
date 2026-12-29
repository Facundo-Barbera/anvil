import {
  CreateTagsCommand,
  DeleteTagsCommand,
  DescribeInstancesCommand,
  type EC2Client,
  ModifyInstanceAttributeCommand,
  type Instance,
  StartInstancesCommand,
  StopInstancesCommand,
} from "@aws-sdk/client-ec2";
import { GetObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import type { Fleet, Machine, SavedTurns } from "./lifecycle";

const TAGS = {
  managed: "anvil:managed",
  limitMinutes: "anvil:limit-minutes",
  thread: "anvil:thread",
  idleSince: "anvil:idle-since",
  savedAt: "anvil:saved-at",
} as const;

const SHORTEST_LIMIT = 120;

function time(value: string | undefined) {
  const date = new Date(value ?? "");
  return Number.isNaN(date.getTime()) ? null : date;
}

function describe(instance: Instance, threadId: string): Machine {
  const tags = Object.fromEntries((instance.Tags ?? []).map(({ Key, Value }) => [Key, Value]));
  const minutes = Number(tags[TAGS.limitMinutes]);
  const state = instance.State?.Name;
  return {
    id: instance.InstanceId!,
    threadId,
    state: state === "running" || state === "stopped" ? state : "changing",
    startedAt: instance.LaunchTime!,
    idleSince: time(tags[TAGS.idleSince]),
    savedAt: time(tags[TAGS.savedAt]),
    limitMs: (minutes > 0 ? minutes : SHORTEST_LIMIT) * 60_000,
  };
}

export function ec2Fleet(ec2: EC2Client): Fleet {
  return {
    async ofThread(threadId) {
      const { Reservations } = await ec2.send(
        new DescribeInstancesCommand({
          Filters: [
            { Name: `tag:${TAGS.managed}`, Values: ["true"] },
            { Name: `tag:${TAGS.thread}`, Values: [threadId] },
            { Name: "instance-state-name", Values: ["pending", "running", "stopping", "stopped"] },
          ],
        }),
      );
      const machines = (Reservations ?? [])
        .flatMap(({ Instances }) => Instances ?? [])
        .map((instance) => describe(instance, threadId));
      machines.sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
      return machines[0] ?? null;
    },
    async setTags(id, idleSince, savedAt) {
      await ec2.send(
        new CreateTagsCommand({
          Resources: [id],
          Tags: [
            { Key: TAGS.idleSince, Value: idleSince.toISOString() },
            { Key: TAGS.savedAt, Value: savedAt?.toISOString() ?? "" },
          ],
        }),
      );
    },
    async clearTags(id) {
      await ec2.send(
        new DeleteTagsCommand({
          Resources: [id],
          Tags: [{ Key: TAGS.idleSince }, { Key: TAGS.savedAt }],
        }),
      );
    },
    async start(id, userData) {
      await ec2.send(
        new ModifyInstanceAttributeCommand({
          InstanceId: id,
          UserData: { Value: Buffer.from(userData) },
        }),
      );
      await ec2.send(new StartInstancesCommand({ InstanceIds: [id] }));
    },
    async stop(id) {
      await ec2.send(new StopInstancesCommand({ InstanceIds: [id] }));
    },
  };
}

export function s3SavedTurns(s3: S3Client, bucket: string): SavedTurns {
  return {
    async latest(threadId) {
      if (!/^[\w-]{1,128}$/.test(threadId)) throw new Error("Invalid thread id");
      try {
        const { Body } = await s3.send(
          new GetObjectCommand({ Bucket: bucket, Key: `sessions/${threadId}/snapshot.json` }),
        );
        const snapshot: unknown = JSON.parse((await Body?.transformToString()) ?? "null");
        return typeof snapshot === "object" && snapshot !== null && "turnId" in snapshot
          ? String(snapshot.turnId)
          : null;
      } catch (error) {
        if (error instanceof Error && error.name === "NoSuchKey") return null;
        throw error;
      }
    },
  };
}
