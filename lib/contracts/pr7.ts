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

export type PlanDocument = {
  version: number;
  sha256: string;
  html: string;
  sections: { id: string; title: string }[];
};

export type PlanVersion = {
  version: number;
  sha256: string;
  createdByName: string;
  createdAt: string;
};

export interface ThreadSource {
  list(): Promise<ThreadSummary[]>;
  get(threadId: string): Promise<ThreadDetail | null>;
  plan(threadId: string, version?: number): Promise<PlanDocument | null>;
  planVersions(threadId: string): Promise<PlanVersion[]>;
}

export type Named = { id: string; name: string };

export interface Directory {
  projects(): Promise<Named[]>;
  bots(): Promise<Named[]>;
}

export const WHOLE_PLAN = "plan";

export type PlanComment = { section_id: string; text: string };
