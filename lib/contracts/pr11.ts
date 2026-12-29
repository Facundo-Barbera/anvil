import type { DeliveryRequest, ThreadAccess, ThreadState } from "@/lib/threads/types";

export interface PlanReference {
  version: number;
  sha256: string;
}

export interface ThreadRepository {
  threadId: string;
  title: string;
  state: ThreadState;
  repository: string | null;
  access: ThreadAccess;
  askFirst: boolean;
  latestPlan: PlanReference | null;
  approvedPlan: PlanReference | null;
  delivery: DeliveryRequest | null;
}

export interface ThreadRepositoryStore {
  load(threadId: string): Promise<ThreadRepository | null>;
}

export interface BundleStore {
  downloadUrl(threadId: string, commit: string): Promise<string>;
}

export interface WriteLog {
  start(threadId: string, branch: string): Promise<number>;
  finish(writeId: number, pullRequestUrl: string | null): Promise<void>;
}

export type InvokeAction = (request: unknown) => Promise<unknown>;
