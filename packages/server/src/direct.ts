import "server-only";
import { randomBytes } from "node:crypto";
import type { Direct } from "@anvil/protocol";
import { adminClient } from "./supabase/admin";
import { supabaseConfig } from "./supabase/config";

// Lets a machine ask the database about its thread, or the machines function about all machines, without the website.
export async function directAccess(threadId?: string): Promise<Direct> {
  const key = randomBytes(32).toString("base64url");
  const { error } = await adminClient().rpc("issue_direct_key", { p_key: key, p_thread_id: threadId });
  if (error) throw new Error(`issue_direct_key failed: ${error.code}`);
  const { url, key: apikey } = supabaseConfig();
  return { url, apikey, key };
}
