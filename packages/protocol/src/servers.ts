import type { Environment } from "./environment.js";
import type { Boot } from "./machines.js";
import type { RepositoryGrant, TurnGrant } from "./worker.js";

// Where the proxy of a dev server on Fargate listens. Only CloudFront reaches it. No dev server can ask for a port this low.
export const serverPort = 80;
// What that proxy answers itself. The rest goes to the dev server.
export const serverPaths = { open: "/.anvil/open", health: "/.anvil/health" };
// Where its owner gets in, and where CloudFront sends whoever comes while it is off.
export const serverPages = { open: "/api/servers/open", settings: "/settings/servers" };

// What the website signs with the key of one run, and the proxy of that run checks. Each ticket opens it once.
export const openTicketText = (expires: number, nonce: string) => `anvil:open:${expires}.${nonce}`;

export type ServerCpu = NonNullable<Environment["dev"]>["cpu"];
export const serverMemoryGiB = (cpu: ServerCpu) => cpu * 4;
export const serverDiskGiB = 20;

// Prices of Fargate for Linux on ARM in us-east-1. Its public address costs the same as that of a machine.
export const fargateHourlyUsd = { cpu: 0.03238, memoryGiB: 0.00356 };

export interface WantedServer {
  project: string;
  owner: string;
  // Counts the starts of the project.
  run: number;
  branch: string;
  cpu: ServerCpu;
  services: Environment["services"];
  boot: Boot;
  // What the container is made from if there is none yet, and where the machine that makes it writes how it went.
  template: { key: string; url: string } | null;
  resultUrl: string;
}

export type ServersRequest =
  | { action: "start-server"; server: WantedServer }
  // Sends the address of the project to the task that runs now.
  | { action: "route-server"; project: string }
  // Only if it is of this person. AWS knows that too, so it stops also while the database does not answer.
  | { action: "stop-server"; project: string; owner: string }
  // Answers once something about the task is not as in known any more, or after most of a minute.
  | { action: "watch-server"; task: string; known: TaskTimes | null };

// What ECS says about a task, with its own times.
export type TaskTimes = {
  status: string;
  created_at: string | null;
  pull_started_at: string | null;
  pull_stopped_at: string | null;
  started_at: string | null;
  stopped_at: string | null;
  reason: string | null;
};

// The address of a project stays the same. AWS takes some minutes to spread a new one.
export type ServerAddress = { address: string; address_ready: boolean };

export type ServersReply =
  // building waits for the container, and the website starts it again when that is ready.
  | ({ ok: true; outcome: "started"; container: string; task: string } & ServerAddress)
  | ({ ok: true; outcome: "building"; container: string } & ServerAddress)
  | { ok: true; outcome: "watched"; times: TaskTimes | null }
  | { ok: true; outcome: "routed" }
  // How many were on.
  | { ok: true; outcome: "stopped"; tasks: number }
  | { ok: false; message: string };

export type ObservedServer = {
  project: string;
  run: number;
  on: boolean;
  started_at: string;
  stopped_at: string | null;
  // What AWS says about why it is off.
  reason: string | null;
} & Partial<ServerAddress>;

export type BuiltContainer = { container: string; ok: boolean; log: string | null; started_at: string };

export interface ServerGrant {
  // Goes with each report, and reads the repository through the proxy.
  token: string;
  repository: RepositoryGrant;
  branch: string;
  install: string | null;
  dev: Pick<NonNullable<Environment["dev"]>, "run" | "port" | "ready">;
  secrets: NonNullable<TurnGrant["secrets"]> | null;
  // Signs the tickets that let the owner in. Only this run of the server has it.
  openKey: string;
  // The page of anvil that gives such a ticket.
  openUrl: string;
}

export type ServerReport = { state: "ready" } | { state: "idle" } | { state: "failed"; log: string };
