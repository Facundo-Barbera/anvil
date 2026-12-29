export type ThreadState = "queued" | "running" | "waiting" | "done" | "failed" | "canceled";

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
  response: string | null;
  failure: string | null;
};

export type PlanDocument = {
  version: number;
  sha256: string;
  html: string;
  sections: { id: string; title: string }[];
};

export interface ThreadSource {
  list(): Promise<ThreadSummary[]>;
  get(threadId: string): Promise<ThreadDetail | null>;
  latestPlan(threadId: string): Promise<PlanDocument | null>;
}

export type Named = { id: string; name: string };

export interface Directory {
  projects(): Promise<Named[]>;
  bots(): Promise<Named[]>;
}

export const WHOLE_PLAN = "plan";

export type PlanComment = { section_id: string; text: string };

export type ThreadCoreSql = {
  threads: { id: string; client_id: string | null; project_id: string | null };
  transition_thread: {
    args: {
      p_thread_id: string;
      p_action: "approve" | "request_changes";
      p_actor_kind: "owner" | "bot";
      p_actor_id: string | null;
      p_detail: {
        plan_version: number;
        plan_sha256: string;
        delegation_id?: string;
        note?: string;
        comments?: PlanComment[];
      };
    };
    returns: { state: ThreadState; state_version: number };
    raises: "not_found" | "invalid_state" | "stale_plan" | "revision_limit";
  };
};
