import type { RepoCheckpoint } from "./checkpoint.js";
import type { ObjectStore } from "./object-store.js";

export type Snapshot = {
  format: 1;
  threadId: string;
  turnId: string;
  sequence: number;
  sessionId: string | null;
  cwd: string;
  savedAt: string;
  slot: "a" | "b";
  checkpoints: Array<RepoCheckpoint & { key: string }>;
  // Where the database with the conversation is, when the agent has one, and what the worker knows of it.
  conversations?: string;
  read?: string[];
  costUsd?: number;
  unsent?: string;
};

export const threadPrefix = (threadId: string) => {
  if (!/^[\w-]{1,128}$/.test(threadId)) throw new Error("invalid thread id");
  return `sessions/${threadId}/`;
};

export const snapshotKey = (threadId: string) =>
  `${threadPrefix(threadId)}snapshot.json`;

export async function readSnapshot(objects: ObjectStore, threadId: string) {
  const body = await objects.get(snapshotKey(threadId));
  if (body === null) return null;
  const snapshot = JSON.parse(body) as Snapshot;
  if (snapshot.format !== 1 || snapshot.threadId !== threadId) {
    throw new Error("unexpected snapshot format");
  }
  return snapshot;
}
