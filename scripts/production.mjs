// What the scripts that check production share: the database, and the bot they act as. It belongs to the e2e user, so that
// nothing a check makes is in the account of the owner.
import { execFile, execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync } from "node:fs";

export const ORIGIN = process.env.SITE ?? "https://anvil.bixku.dev";
export const BOT = "release-check";
export const REPOSITORY = "Facundo-Barbera/anvil";
export const E2E = "e2e@anvil.bixku.dev";
// The id of that user, in SQL that is given the variable e2e.
export const E2E_ID = "(select user_id from public.people where email = :'e2e')";
// Every test person, as a list in SQL. The second one is for looking by hand that nobody sees what is of somebody else,
// and what it starts is marked as a test too. See docs/e2e.md.
export const TEST_PEOPLE = `('${E2E}', 'e2e-2@anvil.bixku.dev')`;
export const FINAL = ["done", "failed", "canceled"];
export const LOOK_MS = 10_000;

export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @returns {[string, string[]]} */
const psql = (variables) => [
  "psql",
  ["-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", ...Object.entries(variables).flatMap(([key, value]) => ["-v", `${key}=${value}`])],
];

export const sql = (text, variables = {}) => execFileSync(...psql(variables), { input: text, encoding: "utf8" }).trim();

// The same for a check that has a browser. Playwright runs in this process, so while `sql` waits for the database every
// click waits too, and the page goes on without it: an Undo of 10 seconds was gone before the click came.
export const query = (text, variables = {}) =>
  new Promise((resolve, reject) => {
    const { stdin } = /** @type {import("node:child_process").ChildProcessWithoutNullStreams} */ (
      execFile(...psql(variables), { encoding: "utf8" }, (error, found) => (error ? reject(error) : resolve(found.trim())))
    );
    // A psql that ends early closes it, and its exit code already says so.
    stdin.on("error", () => {});
    stdin.end(text);
  });

export function newToken() {
  const token = `anvil_${randomBytes(32).toString("base64url")}`;
  return { token, hash: createHash("sha256").update(token).digest("hex"), hint: token.slice(-4) };
}

const { token, hash, hint } = newToken();
console.log(`::add-mask::${token}`);

// The owner can have a bot with the same name, so the one of the e2e user is asked for by its owner.
export const revoke = (bot = BOT) =>
  sql(
    `update public.client_tokens set revoked_at = clock_timestamp()
     where revoked_at is null and client_id in (select id from public.clients where name = :'bot' and owner_id = ${E2E_ID});`,
    { bot, e2e: E2E },
  );

// A bot has one token without a name at a time, so checks that run side by side each have a bot of their own. It lasts as
// long as the longest job, because checks that share a thread wait for each other.
export function issue(bot = BOT) {
  sql(
    `insert into public.clients (owner_id, name, is_test) select user_id, :'bot', true from public.people where email = :'e2e'
     on conflict (owner_id, name) do update set is_test = true;`,
    { bot, e2e: E2E },
  );
  revoke(bot);
  sql(
    `insert into public.client_tokens (client_id, owner_id, token_hash, hint, expires_at)
     select id, owner_id, :'hash', :'hint', now() + interval '2 hours' from public.clients
     where name = :'bot' and owner_id = ${E2E_ID};`,
    { bot, e2e: E2E, hash, hint },
  );
}

// A bot of the e2e user with a name of its own, which lives as long as one check. It starts no thread, so nothing keeps it
// from being deleted. A check that was killed leaves one whose token ends within the hour, and the next one deletes it.
export async function borrowBot(kind) {
  const own = newToken();
  const name = `${kind}-${own.hash.slice(0, 8)}`;
  console.log(`::add-mask::${own.token}`);
  await query(
    `begin;
     create temp table old on commit drop as
       select c.id from public.clients c
       where c.owner_id = ${E2E_ID} and c.name ~ ('^' || :'kind' || '-[0-9a-f]{8}$')
         and not exists (select 1 from public.client_tokens t where t.client_id = c.id and t.expires_at > now());
     delete from public.client_tokens where client_id in (select id from old);
     delete from public.clients where id in (select id from old);
     with bot as (
       insert into public.clients (owner_id, name, is_test) values (${E2E_ID}, :'bot', true) returning id, owner_id
     )
     insert into public.client_tokens (client_id, owner_id, token_hash, hint, expires_at)
     select id, owner_id, :'hash', :'hint', now() + interval '1 hour' from bot;
     commit;`,
    { e2e: E2E, kind, bot: name, hash: own.hash, hint: own.hint },
  );
  return {
    name,
    token: own.token,
    async remove() {
      await query(
        `begin;
         delete from public.client_tokens where client_id in (select id from public.clients where name = :'bot' and owner_id = ${E2E_ID});
         delete from public.clients where name = :'bot' and owner_id = ${E2E_ID};
         commit;`,
        { e2e: E2E, bot: name },
      );
      const { status } = await askMcp("status", {}, own.token);
      if (status !== 401) throw new Error(`the deleted token still answers ${status}`);
      return "deleted with its token, which now answers 401";
    },
  };
}

// The e2e token, from AWS Secrets Manager. It is only ever sent to anvil, see docs/e2e.md.
export const e2eToken = () =>
  execFileSync(
    "aws",
    ["secretsmanager", "get-secret-value", "--region", "us-east-1", "--secret-id", "anvil/e2e-token", "--query", "SecretString", "--output", "text"],
    { encoding: "utf8" },
  ).trim();

// The cookies of a new session, each as name=value.
export async function signInAs(person, secret) {
  const response = await fetch(`${ORIGIN}/api/e2e/session?person=${person}`, { method: "POST", headers: { Authorization: `Bearer ${secret}` } });
  if (!response.ok) throw new Error(`Signing in as test person ${person} answered ${response.status}`);
  return response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]);
}

export const askMcp = (name, args, as) =>
  fetch(`${ORIGIN}/api/mcp`, {
    method: "POST",
    headers: {
      ...(as && { Authorization: `Bearer ${as}` }),
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-06-18",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });

export const mcpAnswer = (text) => JSON.parse(text.startsWith("{") ? text : (/^data: (.+)$/m.exec(text)?.[1] ?? "{}"));

// No check wakes a bot when one of its threads finishes.
const unfollowed = (name, args) => (name === "create_thread" || (name === "reply" && args.thread_id) ? { follow: false, ...args } : args);

export async function call(name, args, as = token) {
  const response = await askMcp(name, unfollowed(name, args), as);
  const { result, error } = mcpAnswer(await response.text());
  if (!result || result.isError) {
    const { code, message = error?.message } = result?.structuredContent ?? {};
    throw Object.assign(new Error(`${name} failed (HTTP ${response.status}): ${message}`), { code, status: response.status });
  }
  return result.structuredContent;
}

// Waiting asks the database, which costs the website nothing. What it waited for is then read the way a bot does.
export const stateOf = (id) => sql("select state from public.threads where id = :'id';", { id });
export const viaMcp = async (id) => (await call("status", { thread_id: id })).threads[0];

// A test loses its machine as soon as its turn ends and its work is saved. One that a check writes to again keeps it like a real
// thread, until the check is done with it.
export const KEEP_MACHINE = "update public.threads set keeps_machine = true where id = :'id';";
export const LET_MACHINE_GO = "update public.threads set keeps_machine = false where id = :'id';";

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
