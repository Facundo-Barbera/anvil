import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import { serverClient } from "@/lib/supabase/server";
import { listEndpoints } from "@/lib/webhooks/endpoints";
import { listUndelivered } from "@/lib/webhooks/deliver";

const DAY = 86_400_000;

type Token = { hint: string; expires_at: string; revoked_at: string | null; last_used_at: string | null };
type Row = { id: string; name: string; client_tokens: Token[] };

export type Bot = {
  id: string;
  name: string;
  token: (Token & { state: "active" | "expired" | "revoked"; daysLeft: number }) | null;
  openThreads: number;
  webhook: { url: string; undelivered: Awaited<ReturnType<typeof listUndelivered>> } | null;
};

export async function listBots(): Promise<Bot[]> {
  const [bots, open, endpoints, undelivered] = await Promise.all([
    (await serverClient())
      .from("clients")
      .select("id, name, client_tokens(hint, expires_at, revoked_at, last_used_at)")
      .order("name")
      .order("created_at", { referencedTable: "client_tokens", ascending: false })
      .limit(1, { referencedTable: "client_tokens" })
      .returns<Row[]>(),
    adminClient()
      .from("threads")
      .select("client_id")
      .in("state", ["queued", "running", "waiting"])
      .not("client_id", "is", null),
    listEndpoints(),
    listUndelivered(),
  ]);
  const failure = bots.error ?? open.error;
  if (failure) throw new Error(`Bots could not be loaded: ${failure.code}`);

  const now = Date.now();
  return (bots.data ?? []).map(({ id, name, client_tokens: [token] }) => {
    const daysLeft = token ? Math.max(0, Math.ceil((Date.parse(token.expires_at) - now) / DAY)) : 0;
    const endpoint = endpoints.find((item) => item.bot_id === id);
    return {
      id,
      name,
      token: token
        ? { ...token, daysLeft, state: token.revoked_at ? "revoked" : daysLeft ? "active" : "expired" }
        : null,
      openThreads: open.data?.filter((thread) => thread.client_id === id).length ?? 0,
      webhook: endpoint
        ? { url: endpoint.url, undelivered: undelivered.filter((event) => event.bot_id === id) }
        : null,
    };
  });
}
