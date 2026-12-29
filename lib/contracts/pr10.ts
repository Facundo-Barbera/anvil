export type Turn = {
  turnId: string;
  startedAt: Date;
  endedAt: Date | null;
};

export interface ThreadTurns {
  current(threadId: string): Promise<Turn | null>;
  recordRunning(threadId: string, turnId: string, ms: number): Promise<void>;
  runningMs(threadId: string): Promise<number>;
  timeLimitReached(threadId: string, turnId: string): Promise<void>;
}

export interface BootData {
  issue(threadId: string, purpose: "turn" | "save"): Promise<string>;
}

export type SweptMachine = {
  instance_id: string;
  thread_id: string | null;
  action: "keep" | "stop" | "terminate";
  reason: "active" | "running_limit" | "idle" | "saved_and_idle" | "paused" | "unsaved";
  succeeded: boolean;
};

export type SweeperTick = {
  occurred_at: string;
  machines: SweptMachine[];
};

export type TickJob = {
  name: string;
  run(tick: SweeperTick): Promise<void>;
};
