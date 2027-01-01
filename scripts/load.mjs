// Uses anvil in production as the e2e user with as much at once as on the worst minute of 2027-01-01: machines that wait and that
// work, open pages, requests of pages, bots and flows. It starts no machine and costs nothing. Everything it makes is its own and goes at
// the end. It fails if something did not answer, or was slow. Its log is public, so it prints only numbers.
import { randomBytes } from "node:crypto";
import { borrowBot, call, E2E, E2E_ID, e2eToken, ORIGIN, pause, publish, query, signInAs } from "./production.mjs";

const number = (name, otherwise) => Number(process.env[name] ?? otherwise);
const SECONDS = number("DURATION_S", 120);
const WAITING = number("WAITING", 10);
const WORKING = number("WORKING", 5);
const PAGES = number("PAGES", 3);
const FLOWS = number("FLOWS", 3);
const TITLE = "Load: a thread without a machine";
// What a person calls slow. The incident had seconds and then no answer at all.
const MOST = { "GET /threads": 2_500, "GET /api/threads": 1_500, "GET a thread": 2_500, "MCP status": 1_500, "An open page asks": 1_000, "A machine waits": 1_000, "A machine works": 1_000, "A machine says its progress": 1_000, "A flow is started, answered or read": 5_000 };

const took = {};
const failed = {};
let over = false;

async function timed(name, work) {
  const from = performance.now();
  let problem = null;
  try {
    const response = await work();
    const text = response instanceof Response ? await response.text() : "";
    if (response instanceof Response && response.status !== 200) problem = `HTTP ${response.status}`;
    else if (text === "null") problem = "no answer for this key";
  } catch (error) {
    problem = error.name === "TimeoutError" ? "no answer in 30 s" : (error.code ?? error.name);
  }
  (took[name] ??= []).push(performance.now() - from);
  if (problem) (failed[name] ??= []).push(problem);
}

// Again and again, each one from its own moment.
async function every(ms, work) {
  await pause(Math.random() * ms);
  while (!over) {
    const from = Date.now();
    await work();
    await pause(Math.max(0, from + ms - Date.now()));
  }
}

const vitals = () => ({ memory: { freeMb: 7000, totalMb: 7800 }, disk: { freeMb: 14000, totalMb: 20000 }, load: Math.random(), cpus: 2, processes: [{ name: "node", memoryMb: 300 }], oomKills: 0, lastOomKill: null });

async function makeMachines() {
  const machines = Array.from({ length: WAITING + WORKING }, (_, index) => ({ key: randomBytes(32).toString("base64url"), machine: `i-${randomBytes(9).toString("hex").slice(0, 17)}`, works: index >= WAITING }));
  const made = await query(
    machines.map(({ key, machine, works }) => `begin;
select id from public.create_thread(p_prompt => '${TITLE}', p_title => '${TITLE}', p_profile => 'code', p_owner_id => ${E2E_ID}) \\gset
select state_version as version from public.transition_thread(:'id', 'start', 'system') \\gset
${works ? "" : `update public.threads set state = 'done', response = 'ready' where id = :'id';`}
insert into public.thread_runs (thread_id, state_version, heartbeat_at) values (:'id', :version, now()) on conflict (thread_id) do update set state_version = excluded.state_version, heartbeat_at = now();
insert into public.machines (id, thread_id, runs_on, state, created_at, started_at, observed_at, seen_at) values ('${machine}', :'id', 'ec2-small', 'running', now(), now(), now(), now());
select public.issue_direct_key('${key}', :'id') \\gset none_
select :'id' || ' ' || :version;
commit;`).join("\n"),
    { e2e: E2E },
  );
  return made.split("\n").filter((line) => line.startsWith("thr_")).map((line, index) => ({ ...machines[index], id: line.split(" ")[0], version: Number(line.split(" ")[1]) }));
}

// Only what this check made, with everything that belongs to it.
const removeAll = (recipe) =>
  query(
    `begin;
create temp table gone on commit drop as
  select 'recipe_runs' as what, id::text, 1 as turn from public.recipe_runs where owner_id = ${E2E_ID} and recipe = :'recipe'
  union all select 'threads', id, 2 from public.threads where owner_id = ${E2E_ID} and title = '${TITLE}'
  union all select 'recipes', id::text, 3 from public.recipes where owner_id = ${E2E_ID} and name = :'recipe';
do $$
declare
  parent record;
  child record;
begin
  for parent in select distinct what, turn from gone order by turn loop
    for child in select c.conrelid::regclass as name, a.attname as field from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
      where c.contype = 'f' and c.confrelid = format('public.%I', parent.what)::regclass loop
      execute format('delete from %s where %I::text in (select id from gone where what = %L)', child.name, child.field, parent.what);
    end loop;
    execute format('delete from public.%I where id::text in (select id from gone where what = %L)', parent.what, parent.what);
  end loop;
end $$;
commit;
select (select count(*) from public.threads where owner_id = ${E2E_ID} and title = '${TITLE}') + (select count(*) from public.recipe_runs where owner_id = ${E2E_ID} and recipe = :'recipe');`,
    { e2e: E2E, recipe },
  );

// The address and the public key of the database, from the code of the sign-in page, as a browser has them.
async function database() {
  const page = await (await fetch(`${ORIGIN}/sign-in`)).text();
  for (const [, source] of page.matchAll(/src="([^"]+\.js[^"]*)"/g)) {
    const code = await (await fetch(new URL(source, ORIGIN))).text();
    const url = /https:\/\/[a-z]{20}\.supabase\.co/.exec(code)?.[0];
    const key = /sb_publishable_[\w-]+/.exec(code)?.[0] ?? /eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+/.exec(code)?.[0];
    if (url && key) return { url, key };
  }
  throw new Error("The code of the website does not say where the database is");
}

const tokenOf = (cookies) => {
  const value = cookies.filter((cookie) => /^sb-.+-auth-token(\.\d+)?=/.test(cookie)).sort().map((cookie) => cookie.slice(cookie.indexOf("=") + 1)).join("");
  return JSON.parse(Buffer.from(value.replace(/^base64-/, ""), "base64url").toString()).access_token;
};

const SOURCE = `export default {
  title: "Load check of anvil",
  description: "Waits for an answer, and does nothing else.",
  jobs: { say: { async run({ step, wait }) {
    await step("before", () => ({ outputs: { word: "one" } }));
    await wait("go-on", { ask: "Go on?", choices: ["yes"] });
    return { outputs: { said: "one" } };
  } } },
};`;

async function main() {
  const [cookies, { url, key }, bot] = await Promise.all([signInAs(1, e2eToken()), database(), borrowBot("load")]);
  const cookie = cookies.join("; ");
  const session = tokenOf(cookies);
  const within = () => AbortSignal.timeout(30_000);
  const get = (path) => fetch(`${ORIGIN}${path}`, { headers: { cookie }, redirect: "manual", signal: within() });
  const ask = (name, args, token) =>
    fetch(`${url}/rest/v1/rpc/${name}`, { method: "POST", signal: within(), headers: { apikey: key, "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify(args) });
  const asBot = (name, args) => call(name, args, bot.token);
  const recipe = `load check ${Date.now()}`;
  const runs = [];
  let machines = [];
  try {
    machines = await makeMachines();
    if (machines.length !== WAITING + WORKING) throw new Error("Not every machine was made");
    if (FLOWS) await asBot("save_recipe", { recipe, project: "anvil", source: SOURCE });
    const shown = machines.at(-1);
    const users = [
      ...machines.filter(({ works }) => !works).map((one, turn) => every(2_000, () => timed("A machine waits", () => ask("worker_beat", { p_key: one.key, p_state_version: one.version, p_vitals: (turn++ % 5) ? null : vitals() })))),
      ...machines.filter(({ works }) => works).flatMap((one) => {
        let said = 0;
        return [
          every(5_000, () => timed("A machine works", () => ask("worker_beat", { p_key: one.key, p_state_version: one.version, p_step: 0, p_vitals: vitals() }))),
          every(2_000, () => timed("A machine says its progress", () => ask("worker_progress", { p_key: one.key, p_state_version: one.version, p_from: said++, p_parts: [{ type: "text", text: "One more line of the answer. ".repeat(20) }] }))),
        ];
      }),
      ...Array.from({ length: PAGES }, () => every(5_000, () => timed("An open page asks", () => ask("look_as_me", { p_marks: true, p_thread_id: shown.id, p_turn: shown.version }, session)))),
      ...Array.from({ length: PAGES }, () => every(8_000, async () => {
        await timed("GET /threads", () => get("/threads"));
        await timed("GET /api/threads", () => get("/api/threads"));
        await timed("GET a thread", () => get(`/threads/${shown.id}`));
      })),
      every(4_000, () => timed("MCP status", () => asBot("status", {}))),
      ...Array.from({ length: FLOWS }, () => every(5_000, () => timed("A flow is started, answered or read", async () => {
        const { recipe_run_id: id } = await asBot("start_recipe", { project: "anvil", recipe, inputs: {}, follow: false });
        runs.push(id);
        for (const until = Date.now() + 30_000; Date.now() < until; await pause(1_000)) {
          const [run] = (await asBot("status", { recipe_run_id: id })).recipe_runs;
          if (run.state === "done") return;
          if (run.state === "failed") throw Object.assign(new Error(), { code: "the flow failed" });
          for (const { wait } of run.waits) await asBot("reply", { recipe_run_id: id, wait, outputs: { choice: "yes" } });
        }
        throw Object.assign(new Error(), { code: "the flow did not end in 30 s" });
      }))),
    ];
    console.log(`Began ${new Date().toISOString()}`);
    await pause(SECONDS * 1000);
    over = true;
    await Promise.all(users);
    console.log(`Ended ${new Date().toISOString()}`);
  } finally {
    over = true;
    for (const id of runs) await asBot("cancel", { recipe_run_id: id, reason: "The check ended" }).catch(() => {});
    console.log(`Threads and runs of this check that stay: ${await removeAll(recipe)}`);
    console.log(`Its bot: ${await bot.remove()}`);
  }
  const at = (sorted, part) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))]);
  const problems = [];
  const lines = Object.entries(took).sort().map(([name, all]) => {
    const sorted = all.toSorted((one, other) => one - other);
    const errors = failed[name] ?? [];
    if (errors.length) problems.push(`${name}: ${errors.length} of ${all.length} failed (${[...new Set(errors)].join(", ")})`);
    if (at(sorted, 0.95) > MOST[name]) problems.push(`${name}: p95 ${at(sorted, 0.95)} ms is over ${MOST[name]} ms`);
    return `${name.padEnd(38)} n ${String(all.length).padStart(4)}  p50 ${String(at(sorted, 0.5)).padStart(5)}  p95 ${String(at(sorted, 0.95)).padStart(5)}  max ${String(at(sorted, 1)).padStart(5)} ms  failed ${errors.length}`;
  });
  publish(`${SECONDS} s with ${WAITING} machines that wait, ${WORKING} that work, ${PAGES} pages and ${FLOWS} flows at once`, [...lines, ...problems].join("\n"));
  if (problems.length) process.exitCode = 1;
}

await main();
