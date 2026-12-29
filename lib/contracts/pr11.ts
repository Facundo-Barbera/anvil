export type AccessMode = "none" | "read" | "write";

export type ThreadState = "queued" | "running" | "waiting" | "done" | "failed" | "canceled";

export interface PlanReference {
  version: number;
  sha256: string;
}

export interface DeliveryRequest {
  branch?: string;
  pullRequest?: {
    title?: string;
    body?: string;
    base?: string;
    draft?: boolean;
  };
}

export interface ThreadRepository {
  threadId: string;
  title: string;
  state: ThreadState;
  repository: string | null;
  access: AccessMode;
  askFirst: boolean;
  latestPlan: PlanReference | null;
  approvedPlan: PlanReference | null;
  delivery: DeliveryRequest | null;
}

export interface DeliveryRecord {
  commit: string;
  branch: string;
  pullRequestUrl: string | null;
}

export interface ThreadRepositoryStore {
  load(threadId: string): Promise<ThreadRepository | null>;
  saveDelivery(threadId: string, record: DeliveryRecord): Promise<void>;
}

export interface BundleStore {
  downloadUrl(threadId: string, commit: string): Promise<string>;
}

export type InvokeAction = (request: unknown) => Promise<unknown>;
