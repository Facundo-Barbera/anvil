import "server-only";
import { adminClient } from "@anvil/server/supabase/admin";
import { serverClient } from "@/lib/supabase/server";
import { listWebhooks } from "@anvil/server/webhooks/deliver";
import { stateOf, type TokenState } from "@anvil/server/tokens/state";

const DAY = 86_400_000;

type Token = { hint: string; expires_at: string; revoked_at: string | null; last_used_at: string | null };
type Row = { id: string; name: string; client_tokens: Token[] };

export type Bot = {
  id: string;
  name: string;
  token: (Token & { state: TokenState; daysLeft: number }) | null;
  openThreads: number;
  webhooks: Awaited<ReturnType<typeof listWebhooks>>;
};

export async function listBots(): Promise<Bot[]> {
  const bots = await (await serverClient())
    .from("clients")
    .select("id, name, client_tokens(hint, expires_at, revoked_at, last_used_at)")
    .is("client_tokens.name", null)
    .order("name")
    .order("created_at", { referencedTable: "client_tokens", ascending: false })
    .limit(1, { referencedTable: "client_tokens" })
    .returns<Row[]>();
  if (bots.error) throw new Error(`Bots could not be loaded: ${bots.error.code}`);
  const ids = bots.data.map(({ id }) => id);
  const [open, webhooks] = await Promise.all([
    adminClient()
      .from("threads")
      .select("client_id")
      .in("state", ["queued", "running", "waiting"])
      .in("client_id", ids),
    listWebhooks(ids),
  ]);
  if (open.error) throw new Error(`Bots could not be loaded: ${open.error.code}`);

  const now = Date.now();
  return bots.data.map(({ id, name, client_tokens: [token] }) => {
    const daysLeft = token ? Math.max(0, Math.ceil((Date.parse(token.expires_at) - now) / DAY)) : 0;
    return {
      id,
      name,
      token: token
        ? { ...token, daysLeft, state: stateOf(token) }
        : null,
      openThreads: open.data.filter((thread) => thread.client_id === id).length,
      webhooks: webhooks.filter(({ bot_id }) => bot_id === id),
    };
  });
}
