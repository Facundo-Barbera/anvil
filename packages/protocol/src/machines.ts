export const machineTags = {
  managed: "anvil:managed",
  thread: "anvil:thread",
  runsOn: "anvil:runs-on",
  idleSince: "anvil:idle-since",
  savedTurn: "anvil:saved-turn",
  stoppedAt: "anvil:stopped-at",
  saveAttempts: "anvil:save-attempts",
} as const;

export const threadSessionTag = "thread_id";

export const tickPath = "/api/internal/tick";
export const desktopPort = 5901;

export const computeTypes = {
  "ec2-small": { instanceType: "t4g.medium", diskGiB: 20, hourlyUsd: 0.0386 },
  "ec2-large": { instanceType: "m7g.xlarge", diskGiB: 60, hourlyUsd: 0.1682 },
} as const;

export const diskGiBHourlyUsd = 0.08 / 730;
export const monthlyBudgetUsd = 40;

export type RunsOn = keyof typeof computeTypes;

export type Boot = { url: string; code: string; release: { url: string; sha256: string } };

export interface ObservedMachine {
  id: string;
  thread_id: string | null;
  runs_on: string | null;
  state: "starting" | "running" | "stopping" | "stopped";
  started_at: string;
}

export type MachinesRequest =
  | { action: "start"; threadId: string; runsOn: RunsOn; alive: boolean; boot: Boot }
  | { action: "stop" | "delete" | "desktop"; threadId: string }
  | { action: "clean" };

export type MachinesReply =
  | {
      ok: true;
      outcome: "started" | "running" | "wait" | "stopped" | "deleted" | "none";
      machine: ObservedMachine | null;
      desktop?: { url: string; token: string };
      observedAt: string;
    }
  | { ok: false; message: string };

export interface MachineFacts {
  id: string;
  working: boolean;
  idle_since: string;
  seen_at: string | null;
  turn_id: string | null;
  watched: boolean;
  save_boot: Boot | null;
}

export type MachineChange = { id: string; thread_id: string; action: "stop" | "destroy" | "save" | "give_up" };

export type Tick =
  | { kind: "review"; observed_at: string; machines: ObservedMachine[] }
  | { kind: "report"; changes: MachineChange[] };
