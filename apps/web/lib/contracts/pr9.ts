import type {
  Failure,
  GrantedStep,
  Model,
  PlanProblem,
  SecretCredentials,
  StorageReply,
} from "@anvil/protocol";
import type { ThreadState } from "@/lib/threads/types";
import type { Workflow } from "@/lib/workflow/declaration";

export interface QueuedThread {
  id: string;
  stateVersion: number;
  access: "none" | "read" | "write";
  workflow: Workflow | null;
}

export interface RunningThread extends QueuedThread {
  workflow: Workflow;
  turnId: string;
  steps: GrantedStep[];
  model: Model;
}

export type Beat = { working: boolean; desktop: boolean; controlled: boolean };

export interface ThreadQueue {
  current(threadId: string): Promise<{ state: ThreadState; stateVersion: number; needsApproval: boolean } | null>;
  claim(until: Date): Promise<QueuedThread | null>;
  postpone(threadId: string, stateVersion: number, until: Date, error: string | null): Promise<void>;
  adopt(threadId: string, workflow: Workflow): Promise<void>;
  hold(until: Date): Promise<void>;
  start(threadId: string, stateVersion: number): Promise<RunningThread | null>;
  startSave(threadId: string, stateVersion: number, codeHash: string): Promise<{ turnId: string } | null>;
  heartbeat(threadId: string, stateVersion: number, step?: number): Promise<Beat>;
  finish(
    threadId: string,
    stateVersion: number,
    response: string,
    outputs: Record<string, unknown>,
  ): Promise<boolean>;
  fail(threadId: string, stateVersion: number, failure: Failure): Promise<boolean>;
}

export interface TurnPlans {
  schema(): Record<string, unknown>;
  check(threadId: string, content: Record<string, unknown>): PlanProblem[];
  submit(threadId: string, stateVersion: number, content: Record<string, unknown>): Promise<PlanProblem[]>;
}

export interface ClaudeSecretAccess {
  secretId: string;
  region: string;
  issue(threadId: string): Promise<SecretCredentials>;
}

export interface ThreadStorageAccess {
  bucket: string;
  region: string;
  issue(threadId: string): Promise<StorageReply>;
}
