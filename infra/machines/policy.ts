const minute = 60_000;
// Dev servers on Fargate stop and lose their disks after the same times.
export const idleLimit = 10 * minute;
const silentLimit = 10 * minute;
export const offLimit = 4 * 60 * minute;
export const saveLimit = 3;
const saveSpacing = 10 * minute;

// Only the website can write the code that starts a machine to save its work. It is asked when a try is due, and every 10
// minutes about a machine that was given up, because a new worker may save what an earlier one could not.
export const asksToSave = ({ stoppedAt, saveAttempts }: Pick<Situation, "stoppedAt" | "saveAttempts">, now: number) =>
  saveAttempts < saveLimit ? now - stoppedAt >= saveAttempts * saveSpacing : Math.floor(now / minute) % 10 === 0;

interface Situation {
  running: boolean;
  working: boolean;
  saved: boolean;
  finished: boolean;
  maySave: boolean;
  startedAt: number;
  idleSince: number;
  seenAt: number;
  stoppedAt: number;
  saveAttempts: number;
}

type Action = "keep" | "stop" | "destroy" | "save" | "give_up";

export function decide(machine: Situation, now: number): Action {
  if (machine.working) return "keep";
  if (machine.finished && machine.saved) return "destroy";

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
