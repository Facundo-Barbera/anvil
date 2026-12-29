import type { Failure, Model, Profile, SecretCredentials } from "@/worker/src/protocol";

export interface RoutedThread {
  id: string;
  stateVersion: number;
  prompt: string;
  profile: Profile;
  access: "none" | "read" | "write";
  model: Model;
}

export interface ThreadQueue {
  reserve(options: { limit: number; until: Date }): Promise<RoutedThread | null>;
  release(threadId: string, stateVersion: number): Promise<void>;
  hold(until: Date): Promise<void>;
  start(threadId: string, stateVersion: number): Promise<RoutedThread | null>;
  heartbeat(threadId: string, stateVersion: number): Promise<boolean>;
  finish(threadId: string, stateVersion: number, response: string): Promise<boolean>;
  fail(threadId: string, stateVersion: number, failure: Failure): Promise<boolean>;
}

export interface MachineLauncher {
  supports(profile: Profile): boolean;
  launch(request: {
    threadId: string;
    stateVersion: number;
    profile: Profile;
    userData: string;
  }): Promise<void>;
}

export interface ClaudeSecretAccess {
  secretId: string;
  region: string;
  issue(threadId: string): Promise<SecretCredentials>;
}

export interface WorkerRelease {
  current(): Promise<{ url: string; sha256: string }>;
}
