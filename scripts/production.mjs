// What the scripts that check production share: the database, and the bot they act as.
import { execFile, execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync } from "node:fs";

const ORIGIN = process.env.SITE ?? "https://anvil.bixku.dev";
export const BOT = "release-check";
// BOT is one of the owner. This one is of the e2e user, for the checks whose work shows outside the list of threads, such
// as a plan. Whatever they leave behind, also when they fail, is never in the account of the owner.
const E2E_BOT = "release-check-e2e";
export const REPOSITORY = "Facundo-Barbera/anvil";
export const E2E = "e2e@anvil.bixku.dev";
export const FINAL = ["done", "failed", "canceled"];
export const LOOK_MS = 10_000;

export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const psql = (variables) => [
  "psql",
  ["-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", ...Object.entries(variables).flatMap(([key, value]) => ["-v", `${key}=${value}`])],
];

export const sql = (text, variables = {}) => execFileSync(...psql(variables), { input: text, encoding: "utf8" }).trim();

// The same for a check that has a browser. Playwright runs in this process, so while `sql` waits for the database every
// click waits too, and the page goes on without it: an Undo of 10 seconds was gone before the click came.
export const query = (text, variables = {}) =>
  new Promise((resolve, reject) => {
    const { stdin } = execFile(...psql(variables), { encoding: "utf8" }, (error, found) => (error ? reject(error) : resolve(found.trim())));
    // A psql that ends early closes it, and its exit code already says so.
    stdin.on("error", () => {});
    stdin.end(text);
  });

export function newToken() {
  const token = `anvil_${randomBytes(32).toString("base64url")}`;
  return { token, hash: createHash("sha256").update(token).digest("hex"), hint: token.slice(-4) };
}

const { token, hash, hint } = newToken();
const e2e = newToken();
export const E2E_TOKEN = e2e.token;
for (const secret of [token, E2E_TOKEN]) console.log(`::add-mask::${secret}`);

export const revoke = () =>
  sql(
    `update public.client_tokens set revoked_at = clock_timestamp()
     where revoked_at is null and client_id in (select id from public.clients where name = :'bot'
       or name = :'e2e_bot' and owner_id = (select id from auth.users where email = :'e2e'));`,
    { bot: BOT, e2e_bot: E2E_BOT, e2e: E2E },
  );

export function issue() {
  sql(
    `insert into public.clients (owner_id, name, is_test)
     select owner_id, :'bot', true from public.projects
     where repository = :'repository' and owner_id in (select id from auth.users where email <> :'e2e')
     on conflict (owner_id, name) do nothing;
     insert into public.clients (owner_id, name, is_test) select id, :'e2e_bot', true from auth.users where email = :'e2e'
     on conflict (owner_id, name) do nothing;`,
    { bot: BOT, e2e_bot: E2E_BOT, repository: REPOSITORY, e2e: E2E },
  );
  revoke();
  sql(
    `insert into public.client_tokens (client_id, owner_id, token_hash, hint, expires_at)
     select id, owner_id, :'hash', :'hint', now() + interval '1 hour' from public.clients where name = :'bot';
     insert into public.client_tokens (client_id, owner_id, token_hash, hint, expires_at)
     select c.id, c.owner_id, :'e2e_hash', :'e2e_hint', now() + interval '1 hour'
     from public.clients c join auth.users u on u.id = c.owner_id where u.email = :'e2e' and c.name = :'e2e_bot';`,
    { bot: BOT, hash, hint, e2e_bot: E2E_BOT, e2e_hash: e2e.hash, e2e_hint: e2e.hint, e2e: E2E },
  );
}

export async function call(name, args, as = token) {
  const response = await fetch(`${ORIGIN}/api/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${as}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-06-18",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await response.text();
  const data = text.startsWith("{") ? text : (/^data: (.+)$/m.exec(text)?.[1] ?? "{}");
  const { result, error } = JSON.parse(data);
  if (!result || result.isError) {
    const { code, message = error?.message } = result?.structuredContent ?? {};
    throw Object.assign(new Error(`${name} failed (HTTP ${response.status}): ${message}`), { code, status: response.status });
  }
  return result.structuredContent;
}

// Waiting asks the database, which costs the website nothing. What it waited for is then read the way a bot does.
export const stateOf = (id) => sql("select state from public.threads where id = :'id';", { id });
export const viaMcp = async (id, as = token) => (await call("status", { thread_id: id }, as)).threads[0];

export function expect(met, what) {
  if (!met) throw new Error(what);
}

export const show = (title, response) => console.log(`\n${title}\n${response}\n`);

export function publish(title, evidence) {
  show(title, evidence);
  console.log(`::notice::${title}: ${evidence.replaceAll("%", "%25").replaceAll("\n", " | ")}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${title}\n\n\`\`\`\n${evidence}\n\`\`\`\n`);
  }
}
