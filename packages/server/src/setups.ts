import "server-only";
import { call, row } from "./database/client";
import { sql } from "./database/sql";
import { randomBytes } from "node:crypto";
import { directUrl } from "./direct";
import { setupReports, type Direct, type SetupReports, type StoredSetup } from "@anvil/protocol";

type Of = { thread: string } | { project: string };

// Begins to tell how the machine of a thread or a dev server starts. The machine gets the key and goes on with it. Nothing
// here waits for the database or fails, because a start matters more than what is known about it.
export function beginSetup(of: Of, version: number): { key: Direct; reports: SetupReports } {
  const key = randomBytes(32).toString("base64url");
  const begun = call<void>("begin_setup", {
    p_key: key,
    p_version: version,
    ...("thread" in of ? { p_thread_id: of.thread } : { p_project_id: of.project }),
  }, "Recording the start").catch((error) => console.error(error.message));
  const direct = { url: directUrl(), key };
  return { key: direct, reports: setupReports(direct, { after: begun }) };
}

export async function serverSetups(ownerId: string) {
  const setups = await call<{ project_id: string; setup: StoredSetup }[]>("server_setups", { p_owner: ownerId }, "Loading the starts of the dev servers");
  return new Map(setups.map(({ project_id, setup }) => [project_id, setup]));
}

export const threadSetup = async (threadId: string) =>
  (await row<{ setup: StoredSetup | null }>("Loading the start of the machine", sql`select thread_setup(t) as setup from threads t where t.id = ${threadId}`))!.setup;
