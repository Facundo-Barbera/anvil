import type { Failure, Model, PlanProblem, Profile, SecretCredentials, StorageReply } from "@/worker/src/protocol";

export interface RoutedThread {
  id: string;
  stateVersion: number;
  profile: Profile;
  access: "none" | "read" | "write";
  needsApproval: boolean;
}

export interface RunningThread extends RoutedThread {
  turnId: string;
  prompt: string;
  model: Model;
}

export interface ThreadQueue {
  current(threadId: string): Promise<{ stateVersion: number; profile: Profile; needsApproval: boolean } | null>;
  reserve(options: { limit: number; until: Date }): Promise<RoutedThread | null>;
  release(threadId: string, stateVersion: number): Promise<void>;
  hold(until: Date): Promise<void>;
  start(threadId: string, stateVersion: number): Promise<RunningThread | null>;
  startSave(threadId: string, stateVersion: number, codeHash: string): Promise<{ turnId: string } | null>;
  heartbeat(threadId: string, stateVersion: number): Promise<boolean>;
  finish(
    threadId: string,
    stateVersion: number,
    response: string,
    outputs: Record<string, unknown>,
  ): Promise<boolean>;
  fail(threadId: string, stateVersion: number, failure: Failure): Promise<boolean>;
  failLost(): Promise<void>;
}

export interface TurnPlans {
  schema(): Record<string, unknown>;
  check(threadId: string, content: Record<string, unknown>): PlanProblem[];
  submit(threadId: string, stateVersion: number, content: Record<string, unknown>): Promise<PlanProblem[]>;
}

export interface MachineLauncher {
  supports(profile: Profile): boolean;
  launch(request: {
    threadId: string;
    profile: Profile;
    userData: string;
  }): Promise<void>;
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

export interface BootData {
  issue(threadId: string, purpose: "turn" | "save"): Promise<string>;
}

export interface ThreadMachines {
  remainingMs(threadId: string, limitMs: number): Promise<number>;
  resume(
    threadId: string,
    limitMs: number,
  ): Promise<{ outcome: "running" | "started" | "launch" | "wait" | "time_limit" }>;
  turnEnded(threadId: string): Promise<void>;
}

export interface WorkerRelease {
  current(): Promise<{ url: string; sha256: string }>;
}
