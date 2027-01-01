import "server-only";
import { rows } from "@anvil/server/database/client";
import { sql } from "@anvil/server/database/sql";
import { listWebhooks } from "@anvil/server/webhooks/deliver";
import { stateOf, type TokenState } from "@anvil/server/tokens/state";

const DAY = 86_400_000;

type Token = { hint: string; expires_at: string; revoked_at: string | null; last_used_at: string | null };
type Row = { id: string; name: string; openThreads: number; token: Token | null };

export type Bot = {
  id: string;
  name: string;
  token: (Token & { state: TokenState; daysLeft: number }) | null;
  openThreads: number;
  webhooks: Awaited<ReturnType<typeof listWebhooks>>;
};

export async function listBots(ownerId: string): Promise<Bot[]> {
  const bots = await rows<Row>("Loading the bots", sql`
    select c.id, c.name,
      (select count(*) from threads t where t.client_id = c.id and t.state in ('queued', 'running', 'waiting')) as "openThreads",
      (select json_build_object('hint', k.hint, 'expires_at', k.expires_at, 'revoked_at', k.revoked_at, 'last_used_at', k.last_used_at)
        from client_tokens k where k.client_id = c.id and k.name is null order by k.created_at desc limit 1) as token
    from clients c where c.owner_id = ${ownerId} order by c.name`);
  const webhooks = await listWebhooks(bots.map(({ id }) => id));

  const now = Date.now();
  return bots.map(({ id, name, openThreads, token }) => {
    const daysLeft = token ? Math.max(0, Math.ceil((Date.parse(token.expires_at) - now) / DAY)) : 0;
    return {
      id,
      name,
      token: token
        ? { ...token, daysLeft, state: stateOf(token) }
        : null,
      openThreads,
      webhooks: webhooks.filter(({ bot_id }) => bot_id === id),
    };
  });
}
