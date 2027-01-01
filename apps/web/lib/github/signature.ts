import "server-only";
import { databaseError } from "@/lib/passing";
import { adminClient } from "@/lib/supabase/admin";

// The end of every pull request: whose work it is, also when a bot started it, and where it was done.
export async function signed(body: string, person: string, url: string) {
  const { data, error } = await adminClient().from("people").select("github_login").eq("user_id", person).maybeSingle<{ github_login: string | null }>();
  if (error) throw databaseError("Loading the person", error);
  const by = data?.github_login ? ` by @${data.github_login}` : "";
  return `${body.trimEnd()}\n\nLaunched${by} with anvil: ${url}`.trimStart();
}
