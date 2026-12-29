import type { BootData, ThreadTurns, TickJob, Turn } from "@/lib/contracts/pr10";

export type Machine = {
  id: string;
  threadId: string;
  state: "running" | "stopped" | "changing";
  startedAt: Date;
  idleSince: Date | null;
  savedAt: Date | null;
  limitMs: number;
};

export interface Fleet {
  ofThread(threadId: string): Promise<Machine | null>;
  setTags(id: string, idleSince: Date, savedAt: Date | null): Promise<void>;
  clearTags(id: string): Promise<void>;
  start(id: string, userData: string): Promise<void>;
  stop(id: string): Promise<void>;
}

export interface SavedTurns {
  latest(threadId: string): Promise<string | null>;
}

export type LifecycleServices = {
  fleet: Fleet;
  saved: SavedTurns;
  turns: ThreadTurns;
  boots: BootData;
  now: () => Date;
};

export type Resumed =
  | { outcome: "running" | "started"; machineId: string }
  | { outcome: "launch" | "wait" | "time_limit" };

const MINUTE = 60_000;
const SAVE_RETRY = 60 * MINUTE;
const LIMIT_GRACE = 10 * MINUTE;

export function createLifecycle({ fleet, saved, turns, boots, now }: LifecycleServices) {
  async function recordRunning(threadId: string, turn: Turn) {
    const end = turn.endedAt ?? now();
    const ms = Math.max(0, end.getTime() - turn.startedAt.getTime());
    await turns.recordRunning(threadId, turn.turnId, ms);
    return turns.runningMs(threadId);
  }

  async function settle(machine: Machine, turn: Turn) {
    if (!turn.endedAt) return false;
    const { startedAt } = machine;
    const idleSince = turn.endedAt > startedAt ? turn.endedAt : startedAt;
    const isSaved = (await saved.latest(machine.threadId)) === turn.turnId;
    const tagged =
      machine.idleSince?.getTime() === idleSince.getTime() &&
      isSaved === Boolean(machine.savedAt && machine.savedAt >= startedAt);
    if (!tagged) await fleet.setTags(machine.id, idleSince, isSaved ? now() : null);
    return isSaved;
  }

  async function turnEnded(threadId: string) {
    const turn = await turns.current(threadId);
    if (!turn?.endedAt) return;
    await recordRunning(threadId, turn);
    const machine = await fleet.ofThread(threadId);
    if (machine) await settle(machine, turn);
  }

  async function remainingMs(threadId: string, limitMs: number) {
    return Math.max(0, limitMs - (await turns.runningMs(threadId)));
  }

  async function resume(threadId: string, limitMs: number): Promise<Resumed> {
    if (!(await remainingMs(threadId, limitMs))) return { outcome: "time_limit" };
    const machine = await fleet.ofThread(threadId);
    if (!machine) return { outcome: "launch" };
    if (machine.state === "changing") return { outcome: "wait" };

    await fleet.clearTags(machine.id);
    if (machine.state === "running") return { outcome: "running", machineId: machine.id };
    await fleet.start(machine.id, await boots.issue(threadId, "turn"));
    return { outcome: "started", machineId: machine.id };
  }

  async function review(threadId: string) {
    const [machine, turn] = await Promise.all([fleet.ofThread(threadId), turns.current(threadId)]);
    if (!machine || !turn || machine.state === "changing") return;

    if (!turn.endedAt) {
      if (machine.state !== "running") return;
      const used = await recordRunning(threadId, turn);
      if (used < machine.limitMs + LIMIT_GRACE) return;
      await fleet.stop(machine.id);
      await turns.timeLimitReached(threadId, turn.turnId);
      return;
    }

    const isSaved = await settle(machine, turn);
    const sinceStart = now().getTime() - machine.startedAt.getTime();
    if (isSaved || machine.state === "running" || sinceStart < SAVE_RETRY) return;
    await fleet.start(machine.id, await boots.issue(threadId, "save"));
  }

  const job: TickJob = {
    name: "lifecycle",
    async run(tick) {
      const results = await Promise.allSettled(
        tick.machines.map(async ({ thread_id: threadId, action, reason, succeeded }) => {
          if (!threadId || action === "terminate") return;
          if (action === "keep") return review(threadId);
          const turn = await turns.current(threadId);
          if (reason === "running_limit" && succeeded && turn && !turn.endedAt) {
            await recordRunning(threadId, turn);
            await turns.timeLimitReached(threadId, turn.turnId);
          }
        }),
      );
      const failures = results.flatMap((result) =>
        result.status === "rejected" ? [result.reason] : [],
      );
      if (failures.length) throw new AggregateError(failures, "Some machines were not reviewed");
    },
  };

  return { turnEnded, remainingMs, resume, job };
}

export function everyBoot(script: string) {
  if (!script.startsWith("#!")) throw new Error("Boot data must be a script");
  const boundary = "anvil-boot";
  const part = (type: string, body: string) =>
    `--${boundary}\nContent-Type: ${type}; charset="utf-8"\nMIME-Version: 1.0\n\n${body}\n`;
  return [
    `Content-Type: multipart/mixed; boundary="${boundary}"\nMIME-Version: 1.0\n\n`,
    part("text/cloud-config", "#cloud-config\ncloud_final_modules:\n- [scripts-user, always]"),
    part("text/x-shellscript", script),
    `--${boundary}--\n`,
  ].join("");
}
