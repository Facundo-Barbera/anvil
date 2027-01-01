import "server-only";
import { rows } from "../database/client";
import { sql } from "../database/sql";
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
export async function listNamedTokens(ownerId: string) {
  const [tokens, projects] = await Promise.all([
    rows<Row>("Loading the tokens", sql`
      select t.id, t.client_id, t.name, t.hint, t.project_ids, t.issued_by, t.created_at, t.expires_at, t.revoked_at, t.last_used_at, json_build_object('name', c.name) as bot
      from client_tokens t join clients c on c.id = t.client_id
      where t.owner_id = ${ownerId} and t.name is not null order by t.created_at desc`),
    rows<{ id: string; name: string }>("Loading the projects", sql`select id, name from projects where owner_id = ${ownerId} and access_lost_at is null order by name`),
  ]);

  const newest = new Map<string, Row>();
  for (const token of tokens) {
    const key = JSON.stringify([token.client_id, token.name]);
    if (!newest.has(key)) newest.set(key, token);
  }
  return [...newest.values()].map(({ bot, ...token }) => ({
    ...token,
    bot: bot.name,
    state: stateOf(token),
    projects: projects.filter(({ id }) => token.project_ids.includes(id)).map(({ name }) => name),
  }));
}

export type NamedToken = Awaited<ReturnType<typeof listNamedTokens>>[number];
