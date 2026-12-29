import type { SweeperTick } from "@anvil/protocol";

export type Turn = {
  turnId: string;
  startedAt: Date;
  endedAt: Date | null;
};

export interface ThreadTurns {
  current(threadId: string): Promise<Turn | null>;
  runningMs(threadId: string): Promise<number>;
  timeLimitReached(threadId: string, turnId: string): Promise<void>;
}

export interface BootData {
  issue(threadId: string, purpose: "turn" | "save"): Promise<string>;
}

export type TickJob = {
  name: string;
  run(tick: SweeperTick): Promise<void>;
};
