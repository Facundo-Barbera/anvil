import type { Direct } from "./direct.js";
import type { EnvironmentBuild, WantedTemplate } from "./environment.js";
import type { BuiltContainer, ObservedServer } from "./servers.js";
import type { Vitals } from "./worker.js";

export const machineTags = {
  managed: "anvil:managed",
  thread: "anvil:thread",
  // Of the rehearsal, whose machines anvil in production leaves alone. Those of production have none.
  stage: "anvil:stage",
  // The person whose thread or dev server it is.
  owner: "anvil:owner",
  runsOn: "anvil:runs-on",
  idleSince: "anvil:idle-since",
  savedTurn: "anvil:saved-turn",
  stoppedAt: "anvil:stopped-at",
  saveAttempts: "anvil:save-attempts",
  // The worker release that made those attempts.
  saveRelease: "anvil:save-release",
  // On a base image: the hash of what it has installed.
  base: "anvil:base",
  // On the image of an environment and the machine that builds it: the key of its template and the base it began from.
  environment: "anvil:environment",
  repository: "anvil:repository",
  // On the machine that makes a container for dev servers: the name of that container.
  container: "anvil:container",
  // On what a dev server on Fargate has: the project it belongs to and a hash of the branch it runs.
  server: "anvil:dev-server",
  branch: "anvil:branch",
} as const;

export const threadSessionTag = "thread_id";

export const desktopPort = 5901;

// On-demand Linux prices of us-east-1, from the price list of AWS.
export const computeTypes = {
  "ec2-small": { instanceType: "t4g.large", diskGiB: 16, hourlyUsd: 0.0672 },
  "ec2-large": { instanceType: "m7g.xlarge", diskGiB: 60, hourlyUsd: 0.1632 },
} as const;

// Each machine has a public IPv4 address while it is on, and AWS charges it apart.
export const addressHourlyUsd = 0.005;
// Disks are gp3 and files are in S3 Standard. A part of a month costs that part of the price.
export const diskGiBMonthUsd = 0.08;
export const fileGiBMonthUsd = 0.023;

export type RunsOn = keyof typeof computeTypes;

// With setup the machine reports how its start goes, from its first second. One that only saves has none.
export type Boot = { url: string; code: string; release: { url: string; sha256: string }; setup?: Direct };

export interface ObservedMachine {
  id: string;
  thread_id: string | null;
  runs_on: string | null;
  state: "starting" | "running" | "stopping" | "stopped";
  started_at: string;
  // What EC2 says about why it is off.
  reason: string | null;
  // Set when that is because AWS had no room for it.
  no_room: string | null;
}

export type EndedMachine = Pick<ObservedMachine, "id" | "thread_id" | "reason" | "no_room">;

// What EC2 knows about a machine that was lost, read before anvil touches it.
export interface LossEvidence {
  state: string | null;
  reason: string | null;
  host_check: string | null;
  system_check: string | null;
  console: string | null;
}

// And about one that starts.
export type MachineStanding = Omit<LossEvidence, "console">;

// An earlier website does not say whose thread it is.
export type MachinesRequest =
  | {
      action: "start";
      threadId: string;
      runsOn: RunsOn;
      alive: boolean;
      boot: Boot;
      rehearsedError: string | null;
      template: WantedTemplate | null;
      ownerId?: string;
    }
  | { action: "stop"; threadId: string; lost: boolean }
  | { action: "delete" | "desktop"; threadId: string }
  // Answers once the machine is on or has ended, or after most of a minute.
  | { action: "watch"; threadId: string; machineId: string }
  | { action: "clean" };

export type MachinesReply =
  | {
      ok: true;
      outcome: "started" | "running" | "wait" | "stopped" | "deleted" | "none";
      machine: ObservedMachine | null;
      desktop?: { url: string; token: string };
      evidence?: LossEvidence;
      standing?: MachineStanding;
      // Set when this start also began an image of its environment.
      build?: EnvironmentBuild;
      observedAt: string;
    }
  | { ok: false; message: string; noRoom: string | null };

export interface MachineFacts {
  id: string;
  working: boolean;
  idle_since: string;
  seen_at: string | null;
  turn_id: string | null;
  watched: boolean;
  lost: boolean;
  // Nobody is expected to write to its thread again, so it goes once its work is saved.
  finished: boolean;
  // The last time that its worker saved without a turn, it could not.
  save_failed: boolean;
  // Of a thread that a check of anvil made.
  is_check: boolean;
  // The last figures of a machine that is on.
  vitals: Vitals | null;
  // Said by the database, which cannot write the code that starts a machine to save.
  may_save?: boolean;
  // Said by the website.
  save_boot?: Boot | null;
}

// What the database answers every minute. "due" says that there is work for the website.
export type Watched = { machines: MachineFacts[]; due: boolean };

export type ReviewReply = { machines: MachineFacts[]; direct?: Direct };

export type MachineChange = { id: string; thread_id: string; action: "stop" | "destroy" | "save" | "give_up" };

export type Tick =
  | { kind: "review"; observed_at: string; machines: ObservedMachine[]; ended: EndedMachine[]; direct?: boolean }
  | { kind: "report"; changes: MachineChange[]; losses: { id: string; evidence: LossEvidence }[] }
  | { kind: "build"; build: EnvironmentBuild }
  // Which of them have no use for their image any more. The answer is a list of the same names.
  | { kind: "environments"; repositories: string[] }
  // Every dev server on Fargate that AWS still shows, when something about them changed.
  | { kind: "servers"; servers: ObservedServer[] }
  | { kind: "container"; built: BuiltContainer }
  // Which of these containers no dev server needs any more. The answer is a list of the same names.
  | { kind: "containers"; containers: string[] };

const TELLING = /out of memory|oom-kill|killed process|kernel panic|\bOops\b|BUG:|lockup|blocked for more than|I\/O error|read-only/i;
const LAST_LINES = 8;

// The lines of the kernel that say how a machine ended: the last ones, and earlier ones that tell of a problem. Lines
// that could show what a command was given are left out.
export function kernelLines(log: string) {
  const lines = log
    .split(/\r?\n/)
    .filter((line) => /^\[\s*\d+\.\d+\]/.test(line) && !/audit|cloud-init/i.test(line))
    .map((line) => line.replace(/\p{Cc}/gu, "").slice(0, 200));
  const telling = new Set(lines.filter((line) => TELLING.test(line)).slice(-LAST_LINES));
  return lines.filter((line, index) => index >= lines.length - LAST_LINES || telling.has(line)).join("\n");
}
