import type { HistoryEntry, Thread, ThreadState } from "@/lib/threads/types";

export type ThreadSummary = {
  id: string;
  title: string;
  state: ThreadState;
  waitingFor: "approval" | "reply" | null;
  projectName: string | null;
  createdByName: string;
  updatedAt: string;
  latestPlan: number | null;
  planApproved: boolean;
  notPushed: boolean;
  turns: Turn[];
  silentMs: number | null;
  longTask: boolean;
};

export type Turn = { version: number; ms: number; live: boolean };

export type HistoryItem = Pick<HistoryEntry, "state_version" | "action" | "detail" | "created_at"> & {
  by: string | null;
};

export type ThreadDetail = ThreadSummary &
  Pick<
    Thread,
    | "prompt"
    | "repository"
    | "access"
    | "ask_first"
    | "delivery"
    | "model"
    | "state_version"
    | "latest_plan_sha256"
    | "failure"
  > & {
    pushed: DeliveryOutput | null;
    runsOn: string | null;
    history: HistoryItem[];
  };

export type DeliveryOutput = {
  status: "kept" | "published" | "failed";
  commit?: string;
  branch?: string;
  code?: string;
  message?: string;
  pull_request_url?: string | null;
};

type PlanVersion = {
  version: number;
  sha256: string;
  createdByName: string;
  createdAt: string;
};

export interface ThreadSource {
  list(): Promise<ThreadSummary[]>;
  get(threadId: string): Promise<ThreadDetail | null>;
  planVersions(threadId: string): Promise<PlanVersion[]>;
}

export type Named = { id: string; name: string };

export type Project = Named & { repository: string | null };

export interface Directory {
  projects(): Promise<Project[]>;
  bots(): Promise<Named[]>;
}

export const WHOLE_PLAN = "plan";

export type PlanComment = { section_id: string; text: string };
