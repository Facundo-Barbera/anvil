import "server-only";
import { randomBytes } from "node:crypto";
import { setupReports, type Direct, type SetupReports, type StoredSetup } from "@anvil/protocol";
import { adminClient } from "@/lib/supabase/admin";
import { supabaseConfig } from "@/lib/supabase/config";

type Of = { thread: string } | { project: string };

// Begins to tell how the machine of a thread or a dev server starts. The machine gets the key and goes on with it. Nothing
// here waits for the database or fails, because a start matters more than what is known about it.
export function beginSetup(of: Of, version: number): { key: Direct; reports: SetupReports; isNew: Promise<boolean> } {
  const key = randomBytes(32).toString("base64url");
  const { url, key: apikey } = supabaseConfig();
  const isNew = Promise.resolve(
    adminClient().rpc("begin_setup", {
      p_key: key,
      p_version: version,
      ...("thread" in of ? { p_thread_id: of.thread } : { p_project_id: of.project }),
    }),
  ).then(
    ({ data, error }) => {
      if (error) console.error("The start was not recorded", error.code);
      return data !== false;
    },
    () => true,
  );
  const direct = { url, apikey, key };
  return { key: direct, reports: setupReports(direct, { after: isNew }), isNew };
}

export async function serverSetups(ownerId: string) {
  const { data, error } = await adminClient().rpc("server_setups", { p_owner: ownerId });
  if (error) throw new Error(`Loading the starts of the dev servers failed: ${error.code}`);
  return new Map((data as { project_id: string; setup: StoredSetup }[]).map(({ project_id, setup }) => [project_id, setup]));
}

export async function threadSetup(threadId: string) {
  const { data, error } = await adminClient().from("threads").select("setup:thread_setup").eq("id", threadId).single<{ setup: StoredSetup | null }>();
  if (error) throw new Error(`Loading the start of the machine failed: ${error.code}`);
  return data.setup;
}
