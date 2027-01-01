import "server-only";
import { row } from "../database/client";
import { sql } from "../database/sql";
import { troubleAlarm, type FlowsRequest } from "@anvil/protocol";
import { flowsFunction } from "../later";
import { awsAccess, invoker } from "../router/aws";
import { countTrouble, isInTrouble } from "../trouble";

const MINUTE = 60_000;
// The function ends after 5 minutes, so the rest is for another call of it.
const LOOKS = 4;
const WELL_MS = 1_000;
// One good answer after minutes of silence is enough for the alarm, and not for a person.
const IN_A_ROW = 5;

// A question that reads a table, because a server that only takes the connection can still be standing still.
async function answers() {
  const from = performance.now();
  try {
    const person = await row("Asking whether the database is well", sql`select user_id from people limit 1`);
    return person !== null && performance.now() - from < WELL_MS;
  } catch {
    return false;
  }
}

// Nobody asking says nothing about the database, so silence does not end an incident. While the alarm is on this asks the
// database once a minute, and only says that all is well after 5 good answers in a row. It looks at
// the alarm first, so to start it once too often does nothing.
export async function confirmRecovery(answered = 0) {
  for (let look = 0; look < LOOKS; look += 1) {
    // Not knowing is no reason to stop, because then nobody would end the incident.
    if (!(await isInTrouble().catch(() => true))) return;
    const well = await answers();
    answered = well ? answered + 1 : 0;
    console.log(`The database ${well ? "answered" : "did not answer well"} while its alarm is on, ${answered} in a row`);
    if (!well) await countTrouble(troubleAlarm.threshold);
    else if (answered >= IN_A_ROW) await countTrouble(0);
    await new Promise((resolve) => setTimeout(resolve, MINUTE));
  }
  await askRecovery(answered);
}

export const askRecovery = (answered = 0) => invoker(awsAccess(), flowsFunction()).send({ confirm: { answered } } satisfies FlowsRequest);
