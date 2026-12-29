import type { DeliveryRequest, ThreadAccess, ThreadProfile, ThreadState } from "@/lib/threads/types";
import type { PlanContent } from "@/lib/plans";

export type Model = "sonnet" | "opus";

export type ErrorCode =
  | "unauthorized"
  | "invalid_input"
  | "not_found"
  | "rate_limited"
  | "internal"
  | "project_not_found"
  | "access_not_allowed"
  | "write_not_granted"
  | "limit_reached"
  | "idempotency_conflict"
  | "no_plan"
  | "version_not_found"
  | "invalid_state"
  | "stale_plan"
  | "not_delegated"
  | "own_plan"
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
  ownerId: string;
}

export interface NewThread {
  prompt: string;
  profile: ThreadProfile;
  title?: string;
  project?: string;
  access: ThreadAccess;
  askFirst: boolean;
  model?: Model;
  delivery?: DeliveryRequest;
  idempotencyKey?: string;
}

export interface Thread {
  id: string;
  title: string;
  state: ThreadState;
  stateVersion: number;
  waitingFor: "approval" | "reply" | null;
  question: string | null;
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

export interface PlanSubmission {
  content: PlanContent;
  baseCommit?: string;
}

export interface SubmittedPlan {
  thread: Thread;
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

export interface ProjectAccess {
  project: string;
  write: boolean;
  writeUntil: string | null;
}

export interface ThreadCore {
  create(bot: Bot, input: NewThread): Promise<Thread>;
  get(bot: Bot, threadId: string): Promise<Thread>;
  listOpen(bot: Bot): Promise<Thread[]>;
  projects(bot: Bot): Promise<ProjectAccess[]>;
  plan(bot: Bot, threadId: string, version?: number): Promise<Plan>;
  submitPlan(bot: Bot, threadId: string, submission: PlanSubmission): Promise<SubmittedPlan>;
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
  threads: ThreadCore;
  worker: Worker | null;
}
