import "server-only";
import { row } from "../database/client";
import { sql } from "../database/sql";

// The end of every pull request: whose work it is, also when a bot started it, and where it was done.
export async function signed(body: string, person: string, url: string) {
  const known = await row<{ github_login: string | null }>("Loading the person", sql`select github_login from people where user_id = ${person}`);
  const by = known?.github_login ? ` by @${known.github_login}` : "";
  return `${body.trimEnd()}\n\nLaunched${by} with anvil: ${url}`.trimStart();
}
