import type { Writable } from "node:stream";
import type { FlowsRequest } from "@anvil/protocol";
import { finishLater, hostInFunction } from "@anvil/server/later";
import { tellIncident } from "@anvil/server/webhooks/incident";
import { streamifyResponse } from "./http";
import { settle } from "./settings";
import { confirmRecovery } from "@anvil/server/webhooks/recovery";
import { onMinute } from "./minute";
import { onTick } from "./tick";
import { onWake } from "./wake";

hostInFunction(onWake);

async function onCall(request: FlowsRequest) {
  await settle();
  if ("confirm" in request) return confirmRecovery(request.confirm.answered);
  if ("alarmData" in request) return tellIncident(request).finally(() => confirmRecovery());
  if ("minute" in request) return onMinute();
  if ("tick" in request) return onTick(request.tick);
  await onWake(request.wake);
  return { ok: true };
}

// What goes on by itself: the flows, the threads that wait for a machine, the webhooks, the job of every minute and the alarm
// of the database. It has no address. It streams so that the machines function has its answer before what goes on after it.
export const handler = streamifyResponse(async (event: FlowsRequest, stream: Writable) => {
  try {
    stream.end(JSON.stringify(await onCall(event)));
  } finally {
    await finishLater();
  }
});
