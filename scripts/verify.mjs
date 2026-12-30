import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";

const ORIGIN = "https://anvil.bixku.dev";
const BOT = "release-check";
const REPOSITORY = "Facundo-Barbera/anvil";
const E2E = "e2e@anvil.bixku.dev";
const PROMPT = "List the top-level folders of this repository. Change nothing.";
const FINAL = ["done", "failed", "canceled"];
const LOOK_MS = 10_000;
const PATIENCE_MS = 20 * 60_000;
const HOT_LIMIT_S = 10;

const sql = (query, variables = {}) =>
  execFileSync(
    "psql",
    ["-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", ...Object.entries(variables).flatMap(([key, value]) => ["-v", `${key}=${value}`])],
    { input: query, encoding: "utf8" },
  ).trim();

const token = `anvil_${randomBytes(32).toString("base64url")}`;
console.log(`::add-mask::${token}`);

const revoke = () =>
  sql(
    `update public.client_tokens set revoked_at = clock_timestamp()
     where revoked_at is null and client_id in (select id from public.clients where name = :'bot');`,
    { bot: BOT },
  );

function issue() {
  sql(
    `insert into public.clients (owner_id, name)
     select owner_id, :'bot' from public.projects
     where repository = :'repository' and owner_id in (select id from auth.users where email <> :'e2e')
     on conflict (owner_id, name) do nothing;`,
    { bot: BOT, repository: REPOSITORY, e2e: E2E },
  );
  revoke();
  sql(
    `insert into public.client_tokens (client_id, owner_id, token_hash, hint, expires_at)
     select id, owner_id, :'hash', :'hint', now() + interval '1 hour' from public.clients where name = :'bot';`,
    { bot: BOT, hash: createHash("sha256").update(token).digest("hex"), hint: token.slice(-4) },
  );
}

async function call(name, args) {
  const response = await fetch(`${ORIGIN}/api/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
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
    throw new Error(`${name} failed (HTTP ${response.status}): ${result?.structuredContent?.message ?? error?.message}`);
  }
  return result.structuredContent;
}

async function finished(id, look) {
  const started = Date.now();
  for (let last = ""; Date.now() - started < PATIENCE_MS; ) {
    const thread = await look(id);
    if (thread.state !== last) console.log(`${id}: ${thread.state} after ${Math.round((Date.now() - started) / 1000)} s`);
    last = thread.state;
    if (last === "done") return thread.response;
    if (FINAL.includes(last)) throw new Error(`${id} ended as ${last}: ${thread.failure}`);
    await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
  }
  throw new Error(`${id} did not finish in time`);
}

const viaMcp = async (id) => (await call("status", { thread_id: id })).threads[0];
const viaDatabase = (id) =>
  JSON.parse(
    sql("select json_build_object('state', state, 'response', response, 'failure', failure ->> 'message') from public.threads where id = :'id';", { id }),
  );
const show = (title, response) => console.log(`\n${title}\n${response}\n`);

// From the reply to the first part of the answer that reached the database.
const firstAnswer = (id) =>
  Number(
    sql(
      `with replied as (select max(state_version) as version from public.thread_history where thread_id = :'id' and action = 'reply')
       select round(extract(epoch from min(p.created_at) - h.created_at)::numeric, 1)
       from replied
       join public.thread_history h on h.thread_id = :'id' and h.state_version = replied.version
       join public.thread_parts p on p.thread_id = :'id' and p.state_version > replied.version
       group by h.created_at;`,
      { id },
    ) || NaN,
  );

async function followUp(id, name) {
  await call("reply", { thread_id: id, message: "How many folders did you list? Answer with the number only." });
  show(`${name} in ${id}`, await finished(id, viaMcp));
  const seconds = firstAnswer(id);
  console.log(`${name}: first answer after ${seconds} s`);
  if (Number.isNaN(seconds)) throw new Error(`${name}: the answer did not stream`);
  return seconds;
}

const newMachines = () => sql("select public.new_machine_seconds();") || "an unknown number of";

function showStart(id) {
  const seconds = sql(
    `select round(extract(epoch from started.created_at - created.created_at)::numeric, 1)
     from public.thread_history created join public.thread_history started using (thread_id)
     where thread_id = :'id' and created.state_version = 1 and started.state_version = 2;`,
    { id },
  );
  console.log(`::notice::${id}: work started on a new machine after ${seconds} s`);
}

async function machineStopped(id) {
  const started = Date.now();
  while (Date.now() - started < PATIENCE_MS) {
    if (sql("select state from public.machines where thread_id = :'id' order by started_at desc limit 1;", { id }) === "stopped") return;
    await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
  }
  throw new Error(`The machine of ${id} did not stop when it was idle`);
}

async function bot() {
  const { thread_id: id } = await call("create_thread", { project: "anvil", prompt: PROMPT });
  show(`Bot thread ${id}`, await finished(id, viaMcp));
  showStart(id);
  const hot = await followUp(id, "Hot follow-up");
  if (hot > HOT_LIMIT_S) throw new Error(`The hot follow-up took ${hot} s, more than ${HOT_LIMIT_S} s`);
  await machineStopped(id);
  await followUp(id, "Follow-up after the idle stop");
}

// The same call the composer makes for the owner, who can only sign in with a passkey.
async function composer() {
  const id = sql(
    `select id from public.create_thread(p_prompt => :'prompt', p_profile => 'code', p_model => 'sonnet', p_access => 'write',
       p_delivery => '{}', p_repository => :'repository',
       p_project_id => (select id from public.projects where repository = :'repository'
         and owner_id in (select id from auth.users where email <> :'e2e') limit 1));`,
    { prompt: PROMPT, repository: REPOSITORY, e2e: E2E },
  );
  show(`Composer thread ${id}`, await finished(id, viaDatabase));
  showStart(id);
  const [parts, pushed] = sql(
    `select (select count(*) from public.thread_parts where thread_id = :'id'), outputs ? 'delivery'
     from public.threads where id = :'id';`,
    { id },
  ).split("|");
  console.log(`${id}: ${parts} live parts stored, commits pushed: ${pushed === "t" ? "yes" : "no"}`);
  if (parts === "0") throw new Error("The conversation did not stream");
}

issue();
try {
  const { repositories } = await call("list_available_repos", {});
  console.log(`The GitHub App can see ${repositories.length} repositories`);
  const wanted = process.env.REGISTER_ALL === "true" ? repositories.map(({ repository }) => repository) : [REPOSITORY];
  for (const repository of wanted) await call("register_project", { repository });
  const after = (await call("list_available_repos", {})).repositories;
  console.log(`${after.filter(({ project }) => project).length} of them are projects`);
  console.log(`::notice::New machines before this run: work started after ${newMachines()} s, the median of the last 3`);
  const results = await Promise.allSettled([bot(), composer()]);
  console.log(`::notice::New machines now: work started after ${newMachines()} s, the median of the last 3`);
  for (const { reason } of results.filter(({ status }) => status === "rejected")) {
    console.log(`::error::${reason.message}`);
    process.exitCode = 1;
  }
} finally {
  revoke();
}
