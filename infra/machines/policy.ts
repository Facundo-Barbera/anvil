const minute = 60_000;
const idleLimit = 10 * minute;
const silentLimit = 10 * minute;
const offLimit = 4 * 60 * minute;
export const saveLimit = 3;
const saveSpacing = 10 * minute;

export interface Situation {
  running: boolean;
  working: boolean;
  saved: boolean;
  maySave: boolean;
  startedAt: number;
  idleSince: number;
  seenAt: number;
  stoppedAt: number;
  saveAttempts: number;
}

export type Action = "keep" | "stop" | "destroy" | "save" | "give_up";

export function decide(machine: Situation, now: number): Action {
  if (machine.working) return "keep";

  if (machine.running) {
    const idle = now - Math.max(machine.idleSince, machine.startedAt);
    const silent = now - Math.max(machine.seenAt, machine.startedAt);
    return idle >= idleLimit || silent >= silentLimit ? "stop" : "keep";
  }

  const off = now - machine.stoppedAt;
  if (machine.saved) return off >= offLimit ? "destroy" : "keep";
  if (!machine.maySave) return "keep";
  if (machine.saveAttempts >= saveLimit) return "give_up";
  return off >= machine.saveAttempts * saveSpacing ? "save" : "keep";
}
