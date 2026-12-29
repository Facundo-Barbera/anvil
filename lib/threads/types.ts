export type ThreadState = "queued" | "running" | "waiting" | "done" | "failed" | "canceled";
export type ThreadProfile = "code" | "devserver";
export type ThreadAccess = "none" | "read" | "write";
export type Outputs = Record<string, unknown>;
export type Failure = { code: string; message: string };

export type Actor = { kind: "owner" } | { kind: "bot"; id: string } | { kind: "system" };
export type Caller = Exclude<Actor, { kind: "system" }>;

export type DeliveryRequest = {
  branch?: string;
  pullRequest?: { title?: string; body?: string; base?: string; draft?: boolean };
};

export type Thread = {
  id: string;
  client_id: string | null;
  project_id: string | null;
  title: string;
  prompt: string;
  profile: ThreadProfile;
  repository: string | null;
  access: ThreadAccess;
  ask_first: boolean;
  delivery: DeliveryRequest | null;
  model: string | null;
  idempotency_key: string | null;
  state: ThreadState;
  state_version: number;
  waiting_for: "approval" | "reply" | null;
  question: string | null;
  latest_plan_version: number | null;
  latest_plan_sha256: string | null;
  approved_plan_version: number | null;
  approved_plan_sha256: string | null;
  response: string | null;
  outputs: Outputs;
  failure: Failure | null;
  created_at: string;
  updated_at: string;
};

export type NewThread = {
  prompt: string;
  profile: ThreadProfile;
  title?: string;
  project_id?: string;
  repository?: string;
  access?: ThreadAccess;
  ask_first?: boolean;
  delivery?: DeliveryRequest;
  model?: string;
  idempotency_key?: string;
};

export type PlanReference = { plan_version: number; plan_sha256: string };
export type Decision = PlanReference & { delegation_id?: string };

export type Transition =
  | { action: "start" }
  | { action: "ask"; question: string }
  | ({ action: "propose" } & PlanReference)
  | { action: "finish"; response: string; outputs?: Outputs }
  | { action: "fail"; failure: Failure }
  | { action: "reply"; message: string }
  | ({ action: "approve"; note?: string } & Decision)
  | ({ action: "request_changes"; comments: { section_id: string; text: string }[] } & Decision)
  | { action: "cancel"; reason?: string };

export type HistoryEntry = {
  thread_id: string;
  state_version: number;
  action: "create" | Transition["action"];
  from_state: ThreadState | null;
  to_state: ThreadState;
  actor_kind: Actor["kind"];
  actor_id: string | null;
  detail: Record<string, unknown>;
  created_at: string;
};

export type ThreadEvent = {
  seq: number;
  id: string;
  thread_id: string;
  state_version: number;
  type: `thread.${ThreadState}`;
  thread: Pick<Thread, "id" | "title" | "state" | "waiting_for" | "state_version">;
  occurred_at: string;
};
