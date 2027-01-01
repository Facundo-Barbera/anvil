import type { Tick } from "./machines.js";

// The two functions of AWS that do the work of anvil that no page waits for. backend answers everybody over its address, and
// flows does what goes on by itself, so that no call has to wait for an instance that is busy with that. Their names are
// fixed, because they and the machines function know each other.
export const backendName = "anvil-backend";
export const flowsName = "anvil-flows";

// What only the website knows, as one SecureString of Parameter Store. See settings.ts of packages/server.
export const backendSettings = "/anvil/backend-settings";
export const rehearsalSettings = "/anvil/rehearsal-settings";
export const settingsPath = "/api/internal/settings";

export type Wake =
  // Every flow that can go on, then the threads that wait for a machine and the webhooks that are due. repository is the one
  // that something happened in, if that is known, and event what GitHub called it.
  | { kind: "recipes"; repository?: string; event?: string }
  | { kind: "threads" }
  | { kind: "webhooks" }
  // What a run that is over sent to CI.
  | { kind: "discard"; run: { id: string; owner_id: string; project_id: string } };

// What a release knows: a hash of when each variable of Vercel that it does not set itself changed, and the worker it
// published.
export type ReleaseSettings = { variables: string; worker?: { ANVIL_WORKER_RELEASE_URL: string; ANVIL_WORKER_RELEASE_SHA256: string } };

// What a release asks backend directly. Everybody else comes over its address, and every route there asks who it is.
export type BackendRequest = { release: ReleaseSettings };
// minute is the schedule, which asks whether anything is due.
export type FlowsRequest = { minute: true } | { wake: Wake } | { tick: Tick } | AlarmChange | { confirm: { answered: number } };

// Each question to the database that failed or took too long. As many as threshold in a minute turn the alarm of CloudWatch on, and it
// says so when it changes.
export const troubleMetric = { namespace: "anvil/database", metricName: "Trouble" };
export const troubleAlarm = { name: "anvil-database", threshold: 3 };
type AlarmState = { value: "OK" | "ALARM" | "INSUFFICIENT_DATA"; reason: string; timestamp: string };
export type AlarmChange = { alarmData: { state: AlarmState; previousState?: AlarmState } };
