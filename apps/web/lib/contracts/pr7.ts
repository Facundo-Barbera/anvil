import type { ThreadState } from "@/lib/threads/types";

export type ThreadSummary = {
  id: string;
  title: string;
  state: ThreadState;
  waitingFor: "approval" | "reply" | null;
  projectName: string | null;
  createdByName: string;
  updatedAt: string;
};

export type ThreadDetail = ThreadSummary & {
  prompt: string;
  question: string | null;
  response: string | null;
  failure: string | null;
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
