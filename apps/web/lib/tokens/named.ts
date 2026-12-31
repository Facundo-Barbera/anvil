import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { stateOf, type TokenDates } from "./state";

type Row = TokenDates & {
  id: string;
  client_id: string;
  name: string;
  hint: string;
  project_ids: string[];
  issued_by: string | null;
  created_at: string;
  last_used_at: string | null;
  bot: { name: string };
};

// The tokens that bots issued, newest first. Of those with the same bot and name, only the newest one can still work.
export async function listNamedTokens(client: SupabaseClient, ownerId: string) {
  const [tokens, projects] = await Promise.all([
    client
      .from("client_tokens")
      .select("id, client_id, name, hint, project_ids, issued_by, created_at, expires_at, revoked_at, last_used_at, bot:clients(name)")
      .eq("owner_id", ownerId)
      .not("name", "is", null)
      .order("created_at", { ascending: false })
      .returns<Row[]>(),
    client.from("projects").select("id, name").eq("owner_id", ownerId).order("name").returns<{ id: string; name: string }[]>(),
  ]);
  const failure = tokens.error ?? projects.error;
  if (failure) throw new Error(`The tokens could not be loaded: ${failure.code}`);

  const newest = new Map<string, Row>();
  for (const token of tokens.data ?? []) {
    const key = JSON.stringify([token.client_id, token.name]);
    if (!newest.has(key)) newest.set(key, token);
  }
  return [...newest.values()].map(({ bot, ...token }) => ({
    ...token,
    bot: bot.name,
    state: stateOf(token),
    projects: (projects.data ?? []).filter(({ id }) => token.project_ids.includes(id)).map(({ name }) => name),
  }));
}

export type NamedToken = Awaited<ReturnType<typeof listNamedTokens>>[number];
