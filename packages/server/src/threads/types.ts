import type { Attachment, Environment, Failure as WorkerFailure, StoredChoice, WantedModel } from "@anvil/protocol";
import type { Workflow } from "../workflow/declaration";

export type ThreadState = "queued" | "running" | "waiting" | "done" | "failed" | "canceled";
export type ThreadAccess = "none" | "read" | "write";
type Outputs = Record<string, unknown>;
type Failure = { code: string; message: string; account?: string; detail?: string; resetsAt?: string } & Pick<WorkerFailure, "delivery">;

export type Actor = { kind: "owner"; id: string } | { kind: "bot"; id: string } | { kind: "system" };
export type Caller = Exclude<Actor, { kind: "system" }>;

export type DeliveryRequest = {
  branch?: string;
  pullRequest?: { title?: string; body?: string; base?: string; draft?: boolean };
};

// The account that the next turn uses, and what the earlier turns did with each one, as the function claude says it. A
// thread of OpenCode can work without one.
export type AccountOfThread = AccountState & {
  id: string;
  name: string;
  used: { id: string; name: string; turns: number; calls: number; input_tokens: number; output_tokens: number }[];
};

export type AccountState = {
  state: "connected" | "session_failed" | "out_of_limit";
  // Until when it is out of limit.
  until: string | null;
  // What the agent said when it failed.
  problem: string | null;
  // Claude last refused fast mode because the account has no usage credits.
  no_usage_credits: boolean;
};

// A message somebody wrote to a thread, as the table keeps it.
export type SentMessage = StoredChoice & {
  id: string;
  message: string;
  attachments: Attachment[];
  actor_kind: "owner" | "bot";
  actor_id: string | null;
  offered_at: string | null;
  delivered_at: string | null;
  delivered_version: number | null;
  // Since when somebody wants it back, and since when it is out of reach of the agent.
  removing_at: string | null;
  removed_at: string | null;
  idempotency_key: string | null;
  created_at: string;
};

// What a turn really used, as the function models_used adds up its calls. An earlier worker did not tell the effort.
export type ModelUse = {
  turn: number;
  // The id of the model, as the agent names it.
  model: string;
  effort: string | null;
  fast: boolean;
  // Why Claude did not answer in fast mode, when that was asked for.
  fast_refused: string | null;
  account: string | null;
  calls: number;
  // What the agent says that they cost. Claude does not say it.
  cost_usd: number | null;
};

// Its model is the one of the next turn. Without one it is a thread from before there was a choice.
export type Thread = StoredChoice & {
  id: string;
  owner_id: string;
  client_id: string | null;
  // The bot that sees and operates it over MCP: client_id, or for a step of a flow from a plan the bot of that plan.
  bot_id: string | null;
  project_id: string | null;
  title: string;
  prompt: string;
  repository: string | null;
  access: ThreadAccess;
  // A plan has to be approved before the work, also when the workflow asks for none.
  ask_first: boolean;
  delivery: DeliveryRequest | null;
  idempotency_key: string | null;
  state: ThreadState;
  state_version: number;
  waiting_for: "approval" | null;
  latest_plan_version: number | null;
  latest_plan_sha256: string | null;
  approved_plan_version: number | null;
  approved_plan_sha256: string | null;
  response: string | null;
  outputs: Outputs;
  failure: Failure | null;
  // Its bot wants to be woken when it finishes. Null on one from before this was kept.
  follow: boolean | null;
  workflow: Workflow | null;
  // Null until its first machine started.
  environment: Environment | null;
  workflow_step: number;
  recipe_run_id: string | null;
  // Its plan was written by hand, and it never had a turn. Null for every other one.
  only_plan: boolean | null;
  claude?: AccountOfThread | null;
  models_used?: ModelUse[];
  settled_at: string | null;
  machine_report?: string | null;
  undelivered?: Pick<SentMessage, "id" | "message" | "created_at">[];
  rehearsed_aws_error: string | null;
  created_at: string;
  updated_at: string;
};

export type ListedThread = StoredChoice &
  Pick<
    Thread,
    "id" | "title" | "project_id" | "state" | "state_version" | "waiting_for" | "response" | "outputs" | "failure" | "follow" | "settled_at" | "machine_report" | "models_used" | "undelivered"
  > & { claude?: Pick<AccountOfThread, "name" | "state" | "until"> | null };

export type NewThread = WantedModel & {
  prompt: string;
  title?: string;
  project_id?: string;
  repository?: string;
  access?: ThreadAccess;
  ask_first?: boolean;
  delivery?: DeliveryRequest;
  claude_account_id?: string;
  attachments?: Attachment[];
  idempotency_key?: string;
  // Left out, a new thread of a bot is followed, and any other one stays as it is.
  follow?: boolean;
};

export type NewMessage = WantedModel & {
  message: string;
  attachments?: Attachment[];
  idempotency_key?: string;
  follow?: boolean;
};

// How a thread should be in the list of its owner. What is missing stays as it is.
export type Placing = { settled?: boolean; pinned?: boolean; snoozed_until?: string | null; read?: number };

type PlanReference = { plan_version: number; plan_sha256: string };
type Decision = PlanReference & { delegation_id?: string };

export type Transition =
  | { action: "start" }
  | { action: "finish"; response: string; outputs?: Outputs }
  | { action: "fail"; failure: Failure }
  | ({ action: "approve"; note?: string } & Decision)
  | ({ action: "request_changes"; comments: { section_id: string; text: string }[] } & Decision)
  | { action: "cancel"; reason?: string };

export type HistoryEntry = {
  thread_id: string;
  state_version: number;
  action: "create" | "propose" | "reply" | "requeue" | "withdraw" | Transition["action"];
  from_state: ThreadState | null;
  to_state: ThreadState;
  actor_kind: Actor["kind"];
  actor_id: string | null;
  detail: Record<string, unknown>;
  created_at: string;
};

export type DeliveryOutput = {
  status: "kept" | "published" | "failed" | "conflict";
  commit?: string;
  branch?: string;
  code?: string;
  message?: string;
  files?: string[];
  pull_request_url?: string | null;
};

export type Named = { id: string; name: string };

// Where a thread belongs, as the function place of the database says it.
// One that is only a plan never had a turn, and shows in Plans.
export type Place = "current" | "snoozed" | "settled" | "run" | "plan" | "rehearsal";
