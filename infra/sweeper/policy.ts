import { machineTags, type SweepAction, type SweepReason } from "../contracts/pr8";

const minute = 60_000;
const idleStop = 10 * minute;
const idleEnd = 4 * 60 * minute;
const shortestLimit = 120;

export interface Machine {
  running: boolean;
  startedAt: number;
  tags: Record<string, string | undefined>;
}

function timeSince(value: string | undefined, startedAt: number) {
  const time = Date.parse(value ?? "");
  return time >= startedAt ? time : null;
}

function runningLimit(value: string | undefined) {
  const minutes = Number(value);
  return (minutes > 0 && Number.isFinite(minutes) ? minutes : shortestLimit) * minute;
}

export function decide(machine: Machine, now: number): { action: SweepAction; reason: SweepReason } {
  const { running, startedAt, tags } = machine;
  const idleSince = timeSince(tags[machineTags.idleSince], startedAt);
  const saved = timeSince(tags[machineTags.savedAt], startedAt) !== null;

  if (running) {
    if (now - startedAt >= runningLimit(tags[machineTags.limitMinutes])) {
      return { action: "stop", reason: "running_limit" };
    }
    if (idleSince !== null && now - idleSince >= idleStop) return { action: "stop", reason: "idle" };
    return { action: "keep", reason: "active" };
  }

  if (!saved) return { action: "keep", reason: "unsaved" };
  if (idleSince !== null && now - idleSince >= idleEnd) {
    return { action: "terminate", reason: "saved_and_idle" };
  }
  return { action: "keep", reason: "paused" };
}
