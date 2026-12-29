export type ThreadState = "queued" | "running" | "waiting" | "done" | "failed" | "canceled";
export type WaitingFor = "approval" | "reply";
export type Profile = "code" | "devserver";
export type RepositoryAccess = "none" | "read" | "write";
export type Model = "sonnet" | "opus";

export type ErrorCode =
  | "unauthorized"
  | "invalid_input"
  | "not_found"
  | "rate_limited"
  | "internal"
  | "project_not_found"
  | "access_not_allowed"
  | "limit_reached"
  | "idempotency_conflict"
  | "no_plan"
  | "version_not_found"
  | "invalid_state"
  | "stale_plan"
  | "not_delegated"
  | "revision_limit"
  | "approval_pending";

export class ThreadError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly currentState: ThreadState | null;
  readonly reviewUrl: string | null;

  constructor(
    code: ErrorCode,
    message: string,
    details: { retryable?: boolean; currentState?: ThreadState; reviewUrl?: string } = {},
  ) {
    super(message);
    this.name = "ThreadError";
    this.code = code;
    this.retryable = details.retryable ?? false;
    this.currentState = details.currentState ?? null;
    this.reviewUrl = details.reviewUrl ?? null;
  }
}

export interface Bot {
  id: string;
  name: string;
}

export interface BotTokens {
  verify(token: string): Promise<Bot | null>;
}

export interface Delegation {
  id: string;
  onBehalfOf: string;
}

export interface Delegations {
  find(botId: string, project: string | null): Promise<Delegation | null>;
}

export interface NewThread {
  prompt: string;
  profile: Profile;
  title?: string;
  project?: string;
  access: RepositoryAccess;
  askFirst: boolean;
  model?: Model;
  idempotencyKey?: string;
}

export interface Thread {
  id: string;
  title: string;
  prompt: string;
  profile: Profile;
  project: string | null;
  access: RepositoryAccess;
  askFirst: boolean;
  model: Model;
  state: ThreadState;
  stateVersion: number;
  waitingFor: WaitingFor | null;
  response: string | null;
  outputs: Record<string, unknown>;
  machine: string | null;
  failure: string | null;
}

export interface PlanDraft {
  html: string;
  summary: string;
}

export interface Plan extends PlanDraft {
  version: number;
  sha256: string;
}

export interface PlanComment {
  sectionId: string;
  text: string;
}

export interface Approval {
  thread: Thread;
  approvedBy: string;
  onBehalfOf: string;
  delegationId: string;
}

export interface Artifact {
  name: string;
  type: string;
  size: number;
  sha256: string;
  url: string;
  expiresAt: string;
}

export interface ArtifactPage {
  items: Artifact[];
  nextCursor: string | null;
}

export interface ThreadCore {
  create(bot: Bot, input: NewThread): Promise<Thread>;
  get(bot: Bot, threadId: string): Promise<Thread>;
  listOpen(bot: Bot): Promise<Thread[]>;
  plan(bot: Bot, threadId: string, version?: number): Promise<Plan>;
  approve(
    bot: Bot,
    threadId: string,
    decision: { version: number; sha256: string; note?: string },
  ): Promise<Approval>;
  requestChanges(
    bot: Bot,
    threadId: string,
    decision: { version: number; comments: PlanComment[] },
  ): Promise<Thread>;
  reply(bot: Bot, threadId: string, message: string): Promise<Thread>;
  artifacts(
    bot: Bot,
    threadId: string,
    filter: { type?: string; cursor?: string },
  ): Promise<ArtifactPage>;
  cancel(bot: Bot, threadId: string, reason?: string): Promise<Thread>;
}

export interface Worker {
  run(threadId: string): Promise<void>;
}

export interface Services {
  tokens: BotTokens;
  threads: ThreadCore;
  worker: Worker;
}
