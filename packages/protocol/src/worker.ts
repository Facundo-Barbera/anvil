import type { Direct } from "./direct.js";
import type { Environment } from "./environment.js";
import type { Agent, AgentModel, Effort } from "./models.js";

// The address of the GitHub proxy of anvil, and the ticket of the worker as its token. An earlier website sends the address
// at GitHub and a token that reads there.
export interface RepositoryGrant {
  access: "read" | "write";
  cloneUrl: string;
  token: string;
}

export type Setup = "docker" | "postgres" | "redis";

export type Step = { run: string; background?: boolean } | { agent: string } | { approval: string };

export type GrantedStep = Step & { index: number };

export type SecretCredentials = {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
};

export type Attachment = { id: string; name: string; type: string; size: number };

export type AttachedFile = Pick<Attachment, "id" | "name"> & { url: string };

// A message for the agent. offered says that a worker had it before, so the conversation may already hold it. The model
// is the one to go on with from here, or null to keep the one there is. agent is that of the thread, and missing for Claude.
export type TurnMessage = {
  id: string;
  text: string;
  agent?: Agent;
  model: string | null;
  effort?: Effort | null;
  fast?: boolean | null;
  attachments: AttachedFile[];
  offered: boolean;
  // Somebody wants it back, if the agent did not read it yet.
  removing?: boolean;
};

// data-message is the place where the agent got a message that was sent to the thread.
export type ThreadPart =
  | { type: "text"; text: string }
  | { type: "data-message"; id: string }
  | {
      type: "dynamic-tool";
      toolCallId: string;
      toolName: string;
      title?: string;
      state: "input-available" | "output-available" | "output-error";
      input: unknown;
      output?: string;
      errorText?: string;
    };

export type Progress = { from: number; parts: ThreadPart[] };

// A turn that did nothing new for this long, with the last things its agent did. times is how often it did one in a row.
export type Stall = {
  idleMs: number;
  actions: { tool: string; input: string; startedAt: string; endedAt: string | null; times: number }[];
};

type Grant = {
  threadId: string;
  turnId: string;
  workerToken: string;
  // Missing from an earlier website, whose threads are all of Claude.
  agent?: Agent;
  storage: { bucket: string; region: string };
};

// The secret that an agent signs in with, and access to it alone.
export type AccountGrant = { secretId: string; region: string; credentials: SecretCredentials };

export type TurnGrant = Grant & {
  purpose: "turn";
  steps: GrantedStep[];
  setup: Setup[];
  // Missing from an earlier website.
  environment?: Pick<Environment, "install" | "secrets" | "dev"> & { template: { key: string; url: string } | null };
  desktop: boolean;
  artifacts: string[];
  attachments: AttachedFile[];
  messages: TurnMessage[];
  model: string | null;
  effort?: Effort | null;
  fast?: boolean;
  plan: { schema: Record<string, unknown> } | null;
  repository: RepositoryGrant | null;
  // Whose thread it is, for the folder of the turbo cache. An earlier website does not say.
  ownerId?: string;
  claude?: AccountGrant;
  // Null without an account, for the free models.
  opencode?: AccountGrant | null;
  // Where the secrets of the person and of the project are, for commands. Null without any. An earlier website sends none.
  secrets?: { paths: string[]; region: string; credentials: SecretCredentials } | null;
  // What anvil itself gives the commands of this turn, hidden like a secret. An earlier website sends none.
  variables?: Record<string, string> | null;
  // What the agent is told about them. An earlier website sends none.
  notes?: string;
};

export type SaveGrant = Grant & { purpose: "save" };

export type BootGrant = (TurnGrant | SaveGrant) & { direct: Direct };

// How the machine is doing. Processes go by name only, because their arguments can hold secrets.
export interface Vitals {
  memory: { freeMb: number; totalMb: number };
  disk: { freeMb: number; totalMb: number };
  load: number;
  cpus: number;
  processes: { name: string; memoryMb: number }[];
  oomKills: number;
  lastOomKill: string | null;
}

// One answer of the model, a compaction of the conversation, or a try that the API refused. Numbers only.
export interface ModelCall {
  kind: "call" | "compaction" | "retry";
  model: string | null;
  // Everything it read, with what came from the cache.
  inputTokens: number;
  cachedTokens: number;
  // What it wrote to the cache, also part of what it read, and how much of that is kept for an hour. An earlier worker
  // does not say, and neither the rest down to fastRefused.
  cacheWriteTokens?: number;
  cacheWrite1hTokens?: number;
  // The effort that Claude Code applied. Null when it does not say, as for a helper of the agent.
  effort?: Effort | null;
  // Whether Claude answered in fast mode, and why not when that was asked for: a reason of Claude Code, "cooldown",
  // "unknown" when it gave none, or "not_said" when the answer does not even say its speed.
  fast?: boolean;
  fastRefused?: string | null;
  // Everything it wrote, with its thinking.
  outputTokens: number;
  thinkingTokens: number;
  // Until the answer began, and until it ended.
  waitMs: number;
  totalMs: number;
  endedAt: string;
  // What the agent says that it cost. Null when it does not say, as Claude: then the price of its model counts.
  costUsd?: number | null;
}

export type ModelCalls = { from: number; calls: ModelCall[] };

export type LostJournal = { turn: number; endedAt: string | null; lines: string };

export type WorkerEnd = "out_of_memory" | "crashed" | "killed";

// "saving" is true when the machine was on only to save. Then a message says why it could not.
export type Leaving = { message?: string; lost?: boolean; workerEnd?: WorkerEnd; turn?: number; saving?: boolean };

type MachineState = { crash?: "worker" | "machine" | null; desktop: boolean; controlled: boolean };

// What the database answers to the heartbeat of a turn, with the messages the agent did not read yet, by id, and
// those of them that somebody wants back. An earlier database does not say which.
export type TurnBeat = MachineState & { working: boolean; messages: string[]; removing?: string[] };

// And while the worker waits: whether the website has a turn for it, or wants it to leave.
export type WaitingBeat = MachineState & { ready: boolean };

export type NextReply = MachineState & { turn: TurnGrant | null; leave: boolean; workerToken: string };

export type StorageReply = SecretCredentials & { expiration: string };

export type FailureCode =
  | "boot_failed"
  | "agent_error"
  | "machine_lost"
  | "step_failed"
  | "stopped_by_owner"
  | "rate_limited"
  | "session_failed"
  // Its person has none, so no machine started.
  | "no_claude_account"
  | "workflow_invalid"
  | "access_unavailable"
  | "delivery_conflict";

export type Failure = {
  code: FailureCode;
  message: string;
  resetsAt?: string;
  // The account of the agent that is out of limit or whose session failed, and what the agent said.
  account?: string;
  detail?: string;
  workerEnd?: WorkerEnd;
  // What could not be delivered, for "delivery_conflict".
  delivery?: { status: "conflict"; commit: string; branch: string; files: string[]; message?: string };
};

// unresolved says why the agent could not solve a conflict with the default branch, which ends the thread. With null a
// conflict comes back to the worker instead. An earlier worker sends neither and cannot take one back.
export type Delivery = { commit: string; unresolved?: string | null } | { error: string };

// The turn is still open: the agent solves this, and the worker reports again.
export type DeliveryConflict = { branch: string; repository: RepositoryGrant };

// Said with 503: something that the delivery needs did not work now, and the worker reports again later.
export type DeliveryDelayed = { code: "delivery_delayed"; message: string };

export type FinishReply = { conflict?: DeliveryConflict };

export type SavedArtifacts = { saved: number; problems: string[] };

export type NewArtifact = { id: string; name: string; type: string; size: number; sha256: string };

export type PlanProblem = { path: string; message: string };

export type PlanCheck = { errors: PlanProblem[] };

// The output with which an agent says that it ended without doing what it was asked, and why.
export const NOT_ACHIEVED = "not_achieved";

export type FinishReport =
  | { outcome: "done"; response: string; outputs?: Record<string, unknown>; delivery?: Delivery; artifacts?: SavedArtifacts }
  | { outcome: "planned"; plan: Record<string, unknown> }
  | { outcome: "failed"; failure: Failure };

// The models that an agent offered in its session, with the account of the turn.
export type OfferedModels = { models: AgentModel[] };

export type HeartbeatReply = MachineState & { continue: boolean; messages: TurnMessage[]; workerToken: string };

export const attachmentKey = (id: string) => `attachments/${id}`;

export const attachmentPath = ({ id, name }: Pick<Attachment, "id" | "name">) =>
  `/var/lib/anvil-attachments/${id}/${name}`;

export const artifactKey = (threadId: string, id: string) => `artifacts/${threadId}/${id}`;

// One file of a version of a mockup, by the id of that version.
export const mockupKey = (version: string, path: string) => `mockups/${version}/${path}`;

export const deliveryKey = (threadId: string, commit: string) =>
  `sessions/${threadId}/deliveries/${commit}.bundle`;
