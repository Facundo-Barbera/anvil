import type { ReleaseSettings } from "@anvil/protocol";
import { call } from "@anvil/server/database/client";
import { connection } from "@anvil/server/router/server";
import { changeSettings, takeSettings } from "@anvil/server/settings";
import { keepAlertedEndpoint } from "@anvil/server/webhooks/endpoints";
import { askRecovery } from "@anvil/server/webhooks/recovery";

// So that a new worker or a new key counts soon, also where the function goes on running.
const KEPT_MS = 60_000;
let takenAt = 0;

export async function settle() {
  if (Date.now() - takenAt < KEPT_MS) return;
  if (!(await takeSettings()) || connection() === null) throw new Error("There are too few settings in Parameter Store");
  takenAt = Date.now();
}

// After a release, which the database is told too.
export async function onRelease(settings: ReleaseSettings) {
  await changeSettings(settings);
  takenAt = 0;
  await settle();
  await keepAlertedEndpoint();
  // An incident that lost who looks for its end gets another one.
  await askRecovery();
  await call("mark_release", {}, "Telling the database of the release");
}
