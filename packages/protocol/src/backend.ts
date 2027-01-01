import type { Tick } from "./machines.js";

// The function of AWS that does the work of anvil that no page waits for. Its name is fixed, because it and the machines
// function know each other.
export const backendName = "anvil-backend";

// What only the website knows, as one SecureString of Parameter Store. See settings.ts of packages/server.
export const backendSettings = "/anvil/backend-settings";
export const settingsPath = "/api/internal/settings";

export type Wake =
  // Every flow that can go on, then the threads that wait for a machine and the webhooks that are due. repository is the one
  // that something happened in, if that is known.
  | { kind: "recipes"; repository?: string }
  | { kind: "threads" }
  | { kind: "webhooks" }
  // What a run that is over sent to CI.
  | { kind: "discard"; run: { id: string; owner_id: string; project_id: string } };

// What a release knows: a hash of when each variable of Vercel that it does not set itself changed, and the worker it
// published.
export type ReleaseSettings = { variables: string; worker?: { ANVIL_WORKER_RELEASE_URL: string; ANVIL_WORKER_RELEASE_SHA256: string } };

// Whoever may call the function directly. Everybody else comes over its address, and every route there asks who it is.
export type BackendRequest = { wake: Wake } | { tick: Tick } | { release: ReleaseSettings };
