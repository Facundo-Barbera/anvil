import "server-only";
import type { AlarmChange } from "@anvil/protocol";
import { ORIGIN } from "../mcp/links";
import { send } from "./deliver";
import { alertedEndpoint } from "./endpoints";

const PAUSES = [0, 5_000, 20_000];

// The database stopped answering well, or does again. AWS says each only once, and the database may be the one that is down, so
// nothing here asks it. Both notices of one incident have its start in their id.
export async function tellIncident({ alarmData: { state, previousState } }: AlarmChange) {
  const over = state.value === "OK" && previousState?.value === "ALARM";
  if (!over && state.value !== "ALARM") return;
  const endpoint = await alertedEndpoint();
  if (!endpoint) throw new Error("Nobody hears that the database does not answer, because no endpoint is stored for it");

  const since = new Date(over ? previousState.timestamp : state.timestamp);
  const id = `incident_${since.getTime()}${over ? "_recovered" : ""}`;
  const body = JSON.stringify({
    type: over ? "anvil.recovered" : "anvil.unwell",
    id,
    wake: true,
    occurred_at: new Date(state.timestamp).toISOString(),
    incident: {
      since: since.toISOString(),
      url: ORIGIN,
      summary: over
        ? "The database of anvil answers normally again."
        : "The database of anvil fails or is slow, so pages may not load. This comes once, and another notice says when it is over.",
      reason: state.reason,
    },
  });
  for (const pause of PAUSES) {
    await new Promise((resolve) => setTimeout(resolve, pause));
    const { accepted, status, failure } = await send({ ...endpoint, id }, Promise.resolve(body));
    console.log(`Incident notice ${id}: ${accepted ? "delivered" : failure}, HTTP ${status ?? "none"}`);
    if (accepted) return;
  }
  throw new Error(`The notice ${id} was not delivered`);
}
