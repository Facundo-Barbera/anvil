export const machineTags = {
  managed: "anvil:managed",
  limitMinutes: "anvil:limit-minutes",
  thread: "anvil:thread",
  idleSince: "anvil:idle-since",
  savedAt: "anvil:saved-at",
} as const;

export const threadSessionTag = "thread_id";

export type SweepAction = "keep" | "stop" | "terminate";

export type SweepReason = "active" | "running_limit" | "idle" | "saved_and_idle" | "paused" | "unsaved";

export interface SweptMachine {
  instance_id: string;
  thread_id: string | null;
  action: SweepAction;
  reason: SweepReason;
  succeeded: boolean;
}

export interface SweeperTick {
  occurred_at: string;
  machines: SweptMachine[];
}

export const sweeperTickPath = "/api/internal/tick";
