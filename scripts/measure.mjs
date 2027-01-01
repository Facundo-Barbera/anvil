// Measures anvil in production as the e2e user, signed in, and watches the database while workers send heartbeats.
// Fails if it cannot sign in or cannot measure, and says what is missing. Nothing it prints or keeps has a token, a cookie,
// or an id or title of a thread: the log is public.
import { spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { askMcp, call, E2E, E2E_ID, e2eToken, mcpAnswer, newToken, ORIGIN, pause, query, REPOSITORY, signInAs } from "./production.mjs";

const FOLDER = process.argv[2] ?? "measure-evidence";
const MIGRATION = "20270101012000";
const CALLS = 10;
const OPEN_THREADS = 10;
// A review comes once a minute, so this has several of them.
const WINDOW_MS = Number(process.env.WINDOW_S ?? 300) * 1000;
const SAMPLE_MS = 250;
// The machines of the other jobs of Verify need a minute or two until they answer.
const HEARTBEAT_WITHIN_MS = 15 * 60_000;
const BEATS = ["worker_beat", "exchange_beat", "beat_worker"];
const REVIEWS = ["watch_machines", "review_machines", "record_machines"];
const WATCHED = [...BEATS, ...REVIEWS];
// The name of the function or table in a request of the website or of a worker.
const NAME = `substring(query from '"public"\\."(\\w+)"')`;

const problems = [];
const evidence = { site: ORIGIN, startedAt: new Date().toISOString() };

// The first line of a command that failed is the whole command.
function reason({ message }) {
  const lines = message.split("\n").filter((line) => line.trim());
  return (message.startsWith("Command failed") ? lines[1] : lines[0]) ?? "the command failed";
}

async function attempt(what, work) {
  try {
    return await work();
  } catch (error) {
    problems.push(`${what}: ${reason(error)}`);
  }
}

const seconds = (ms) => `${(ms / 1000).toFixed(2)} s`;
const json = async (text, variables) => JSON.parse(await query(text, variables));

// This bot of the e2e user stays, like release-check, because its threads name it. Between two runs it has no token and no open
// thread. Each run has a token of its own, which reaches one project, so two runs at the same time do not end each other's.
const BOT = "measure-check";
const RUN = randomInt(100_000, 1_000_000);
const TOKEN_NAME = `run ${RUN}`;

async function makeToken() {
  const { token, hash, hint } = newToken();
  console.log(`::add-mask::${token}`);
  await query(
    `insert into public.clients (owner_id, name, is_test) values (${E2E_ID}, :'bot', true) on conflict (owner_id, name) do nothing;
     delete from public.client_tokens t using public.clients c
     where c.id = t.client_id and c.owner_id = ${E2E_ID} and c.name = :'bot' and t.expires_at < now();
     insert into public.client_tokens (client_id, owner_id, token_hash, hint, name, project_ids, expires_at)
     select c.id, c.owner_id, :'hash', :'hint', :'name', array_agg(p.id), now() + interval '1 hour'
     from public.clients c join public.projects p on p.owner_id = c.owner_id and p.repository = :'repository'
     where c.owner_id = ${E2E_ID} and c.name = :'bot' group by c.id;`,
    { e2e: E2E, bot: BOT, name: TOKEN_NAME, repository: REPOSITORY, hash, hint },
  );
  return token;
}

// An empty list is answered sooner than that of a bot that works. The database knows these words, and starts no machine for
// the thread: it waits for room until it is canceled.
async function openThreads(token) {
  const made = await Promise.allSettled(
    Array.from({ length: OPEN_THREADS }, (_, index) =>
      call(
        "create_thread",
        { project: REPOSITORY, access: "none", model: "sonnet", title: `Measure ${RUN}, ${index + 1}`, prompt: `Browser check ${RUN} without a machine: say done.` },
        token,
      ),
    ),
  );
  // Only now, because one that is still on its way would be left open.
  const failed = made.find(({ status }) => status === "rejected");
  if (failed) throw failed.reason;
  return made.map(({ value }) => value.thread_id);
}

// Also those of a run that was killed, which are older than any token.
const openOnes = () =>
  query(
    `select t.id from public.threads t join public.clients c on c.id = t.bot_id
     where c.owner_id = ${E2E_ID} and c.name = :'bot' and t.state in ('queued', 'running', 'waiting')
       and (t.title like 'Measure ' || :'run' || ', %' or t.created_at < now() - interval '1 hour');`,
    { e2e: E2E, bot: BOT, run: RUN },
  ).then((found) => found.split("\n").filter(Boolean));

async function cancelThreads(token) {
  const ids = await openOnes();
  await Promise.allSettled(ids.map((thread_id) => call("cancel", { thread_id, reason: "The measurement ended" }, token)));
  const left = (await openOnes()).length;
  if (left) throw new Error(`${left} of ${ids.length} threads are still open`);
  return `${ids.length} canceled, none left open`;
}

async function removeToken(token) {
  await query(
    `delete from public.client_tokens t using public.clients c
     where c.id = t.client_id and c.owner_id = ${E2E_ID} and c.name = :'bot' and t.name = :'name';`,
    { e2e: E2E, bot: BOT, name: TOKEN_NAME },
  );
  const { status } = await askMcp("status", {}, token);
  if (status !== 401) throw new Error(`the deleted token still answers ${status}`);
  return "deleted, and it now answers 401";
}

// Each way says whether the answer is really one for the e2e user, and what it listed.
function waysOf(cookie, token, opened) {
  const get = (address) => (signedIn) =>
    fetch(`${ORIGIN}${address}`, { headers: signedIn ? { Cookie: cookie } : {}, redirect: "manual" });
  let ids = [];
  return [
    {
      name: "GET /api/threads",
      identity: `session of ${E2E}`,
      proof: "every thread of the answer belongs to that user in the database",
      ask: get("/api/threads"),
      async proves(text) {
        ids = JSON.parse(text).map(({ id }) => id);
        if (!ids.length || !ids.every((id) => /^thr_[0-9a-f]{32}$/.test(id))) return false;
        const foreign = await query(
          `select count(*) from unnest('{${ids}}'::text[]) as asked (id)
           where not exists (select 1 from public.threads t where t.id = asked.id and t.owner_id = ${E2E_ID});`,
          { e2e: E2E },
        );
        return foreign === "0" && { threads: ids.length };
      },
    },
    {
      name: "GET /threads",
      identity: `session of ${E2E}`,
      proof: "the page has threads of that user in it",
      ask: get("/threads"),
      proves(text) {
        const threads = ids.filter((id) => text.includes(id)).length;
        return threads > 0 && { threads };
      },
    },
    {
      name: "MCP status",
      identity: `bot ${BOT} of ${E2E}, with a token of this run`,
      proof: "the list has every thread that this run opened, and the database saw this token used",
      ask: (signedIn) => askMcp("status", {}, signedIn && token),
      async proves(text) {
        const { result } = mcpAnswer(text);
        const { threads, recipe_runs: runs } = (!result?.isError && result?.structuredContent) || {};
        const listed = new Set(threads?.map(({ thread_id }) => thread_id));
        if (!opened.length || !opened.every((id) => listed.has(id))) return false;
        const user = await query(
          `select u.email from public.client_tokens t join public.clients c on c.id = t.client_id join auth.users u on u.id = t.owner_id
           where c.name = :'bot' and t.name = :'name' and t.last_used_at is not null;`,
          { bot: BOT, name: TOKEN_NAME },
        );
        return user === E2E && { threads: threads.length, runs: runs.length };
      },
    },
  ];
}

async function measure({ name, ask, proves }) {
  const made = { name, at: new Date().toISOString(), ms: 0, status: null, authenticated: false };
  const from = performance.now();
  const took = () => Math.round(performance.now() - from);
  try {
    const response = await ask(true);
    made.status = response.status;
    const text = await response.text();
    made.ms = took();
    made.listed = (response.status === 200 && (await proves(text))) || null;
    made.authenticated = made.listed !== null;
  } catch (error) {
    made.ms ||= took();
    made.error = reason(error);
  }
  return made;
}

// What the same address says to somebody without a session.
async function stranger({ ask }) {
  const response = await ask(false);
  await response.body?.cancel();
  const target = response.headers.get("location");
  return `${response.status}${target ? ` to ${new URL(target, ORIGIN).pathname}` : ""}`;
}

const facts = () =>
  json(
    `select json_build_object(
       'migration', (select name from supabase_migrations.schema_migrations where version = :'migration'),
       'skips', pg_get_functiondef('public.beat_worker(text, integer, integer, jsonb)'::regprocedure) ilike '%skip locked%',
       'schema', (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace where e.extname = 'pg_stat_statements'),
       'deadlockTimeoutMs', (select setting::int from pg_settings where name = 'deadlock_timeout'),
       'settings', (
         select coalesce(json_object_agg(r.rolname || ' ' || split_part(c, '=', 1), split_part(c, '=', 2)), '{}')
         from pg_db_role_setting s join pg_roles r on r.oid = s.setrole, unnest(s.setconfig) c
         where r.rolname in ('anon', 'service_role', 'authenticator') and split_part(c, '=', 1) in ('statement_timeout', 'lock_timeout')
       )
     );`,
    { migration: MIGRATION },
  );

const counters = (schema) =>
  json(
    `select json_build_object(
       'at', clock_timestamp(), 'reset', d.stats_reset,
       'deadlocks', d.deadlocks, 'rollbacks', d.xact_rollback, 'commits', d.xact_commit,
       'statementsReset', (select stats_reset from ${schema}.pg_stat_statements_info),
       'functions', (
         select coalesce(json_object_agg(what, json_build_object('calls', calls, 'ms', ms)), '{}') from (
           select ${NAME} as what, sum(calls) as calls, sum(total_exec_time) as ms
           from ${schema}.pg_stat_statements
           where dbid = d.datid and ${NAME} = any('{${WATCHED}}')
           group by 1
         ) s
       )
     ) from pg_stat_database d where d.datname = current_database();`,
  );

const MS = { "": 1, ms: 1, s: 1000, min: 60_000, h: 3_600_000 };

function msOf(setting) {
  const [, amount, unit] = /^(\d+)\s*(ms|s|min|h|)$/.exec(setting ?? "") ?? [];
  return Number(amount) * MS[unit] || null;
}

// Workers and reviews ask as anon, and the website as service_role. Without a limit of its own, a role has that of authenticator,
// which signs in for both. The shortest one counts.
function limitOf(settings, name) {
  const limits = ["anon", "service_role"].map((role) => msOf(settings[`${role} ${name}`] ?? settings[`authenticator ${name}`])).filter(Boolean);
  return limits.length ? Math.min(...limits) : null;
}

// What works right now, and who waits for a lock of whom. Only names of functions and tables.
const LOOK = `
  with asked as materialized (
    select pid, query_start, wait_event_type, coalesce(${NAME}, 'other') as what,
      extract(epoch from clock_timestamp() - query_start) * 1000 as ms
    from pg_stat_activity where datname = current_database() and state = 'active' and pid <> pg_backend_pid()
  )
  select json_build_object(
    'works', (select coalesce(json_agg(json_build_object('what', what, 'ms', round(ms))), '[]') from asked where what = any('{${WATCHED}}')),
    'waits', (
      select coalesce(json_agg(json_build_object(
        'key', a.pid || ' ' || a.query_start, 'what', a.what,
        'ms', round(extract(epoch from clock_timestamp() - (select min(l.waitstart) from pg_locks l where l.pid = a.pid and not l.granted)) * 1000),
        'for', (
          select coalesce(json_agg(distinct coalesce(${NAME}, 'other')), '[]')
          from pg_stat_activity where pid = any(pg_blocking_pids(a.pid))
        )
      )), '[]') from asked a where a.wait_event_type = 'Lock'
    )
  );`.replaceAll("\n", " ");

// One connection that is asked again and again.
function watch() {
  const psql = spawn("psql", ["-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1"]);
  const seen = { samples: 0, longestGapMs: 0, longest: {}, waits: new Map() };
  let last = performance.now();
  let rest = "";
  let said = "";
  let over = false;
  let failure = null;

  const looked = () => {
    const now = performance.now();
    seen.longestGapMs = Math.max(seen.longestGapMs, Math.round(now - last));
    last = now;
  };
  const take = (line) => {
    const { works, waits } = JSON.parse(line);
    looked();
    seen.samples += 1;
    for (const { what, ms } of works) seen.longest[what] = Math.max(seen.longest[what] ?? 0, ms);
    for (const { key, what, ms, for: holders } of waits) {
      const known = seen.waits.get(key) ?? { what, ms: 0, for: [] };
      seen.waits.set(key, { what, ms: Math.max(known.ms, ms ?? 0), for: [...new Set([...known.for, ...holders])] });
    }
  };
  const ask = () => void (over || psql.stdin.write(`${LOOK}\n`));

  psql.stdin.on("error", () => {});
  psql.stderr.on("data", (data) => (said += data));
  psql.stdout.on("data", (data) => {
    const lines = (rest + data).split("\n");
    rest = lines.pop();
    for (const line of lines.filter(Boolean)) {
      take(line);
      setTimeout(ask, SAMPLE_MS);
    }
  });
  const ended = new Promise((resolve) => {
    psql.on("error", (error) => resolve((failure = error.message)));
    psql.on("close", (code) => {
      if (code || !over) failure = said.trim() || "the connection ended";
      resolve();
    });
  });
  ask();

  return async () => {
    looked();
    over = true;
    psql.stdin.end();
    await ended;
    if (failure) throw new Error(`watching the locks ended early: ${failure}`);
    return { ...seen, waits: [...seen.waits.values()] };
  };
}

const callsOf = ({ functions }, names) => names.reduce((sum, name) => sum + Number(functions[name]?.calls ?? 0), 0);

async function heartbeat(schema) {
  const from = Date.now();
  const before = callsOf(await counters(schema), BEATS);
  while (callsOf(await counters(schema), BEATS) <= before) {
    if (Date.now() - from > HEARTBEAT_WITHIN_MS) throw new Error("no worker sent a heartbeat, so there is nothing to watch");
    await pause(5000);
  }
}

const machinesHeard = (since) => query("select count(*) from public.machines where seen_at >= :'since'::timestamptz;", { since }).then(Number);

function judge(known, before, after, seen, machines) {
  if (before.reset !== after.reset || before.statementsReset !== after.statementsReset) {
    throw new Error("the statistics of the database were reset during the window");
  }
  const functions = Object.keys(after.functions).map((name) => {
    const calls = Number(after.functions[name].calls) - Number(before.functions[name]?.calls ?? 0);
    const ms = after.functions[name].ms - (before.functions[name]?.ms ?? 0);
    return { name, calls, meanMs: calls > 0 ? Math.round((ms / calls) * 10) / 10 : null, longestSeenMs: seen.longest[name] ?? null };
  });
  if (functions.some(({ calls }) => calls < 0)) throw new Error("the database dropped statistics during the window");
  const between = (waiting, holding) => seen.waits.filter((wait) => waiting.includes(wait.what) && wait.for.some((name) => holding.includes(name)));
  const beatsWaited = between(BEATS, REVIEWS);
  const reviewsWaited = between(REVIEWS, BEATS);
  const limitMs = limitOf(known.settings, "statement_timeout");
  const longestMs = Math.max(0, ...Object.values(seen.longest));
  const result = {
    from: before.at,
    to: after.at,
    samples: seen.samples,
    longestGapMs: seen.longestGapMs,
    beats: callsOf(after, BEATS) - callsOf(before, BEATS),
    reviews: callsOf(after, REVIEWS) - callsOf(before, REVIEWS),
    machines,
    functions,
    waits: seen.waits,
    beatsThatWaitedForAReview: beatsWaited.length,
    reviewsThatWaitedForABeat: reviewsWaited.length,
    deadlocks: after.deadlocks - before.deadlocks,
    rollbacks: after.rollbacks - before.rollbacks,
    commits: after.commits - before.commits,
    statementTimeoutMs: limitMs,
    lockTimeoutMs: limitOf(known.settings, "lock_timeout"),
    longestMs,
    // Whatever is canceled by the limit was running for all of it, so it was seen at most one gap before its end.
    noneCanceled: limitMs === null ? null : longestMs + seen.longestGapMs < limitMs,
  };
  if (!result.beats || !machines) problems.push("The database: no heartbeat in the window");
  if (!result.reviews) problems.push("The database: no review of the machines in the window");
  if (beatsWaited.length) problems.push(`Lock contention: ${beatsWaited.length} heartbeats waited for a review`);
  // A review may wait for the moment that a heartbeat takes, but not for longer than Postgres itself takes for normal.
  const long = reviewsWaited.filter(({ ms }) => ms >= known.deadlockTimeoutMs).length;
  if (long) problems.push(`Lock contention: ${long} reviews waited ${known.deadlockTimeoutMs} ms or more for a heartbeat`);
  if (result.deadlocks) problems.push(`Lock contention: ${result.deadlocks} deadlocks`);
  if (result.noneCanceled === null) problems.push("The database: its statement_timeout could not be read, so canceled statements are not ruled out");
  if (result.noneCanceled === false) {
    problems.push(`The database: a heartbeat or review ran for ${longestMs} ms, seen with gaps of ${seen.longestGapMs} ms, so one may have been canceled at ${limitMs} ms`);
  }
  return result;
}

const listedText = ({ threads, runs }) => `${threads} threads${runs === undefined ? "" : `, ${runs} runs`}`;

function summarize({ name, identity, proof, without }, calls) {
  const own = calls.filter((call) => call.name === name);
  const sorted = own.map(({ ms }) => ms).toSorted((a, b) => a - b);
  const p50 = Math.round((sorted[Math.ceil(sorted.length / 2) - 1] + sorted[Math.floor(sorted.length / 2)]) / 2);
  const statuses = [...Map.groupBy(own, ({ status }) => status ?? "no answer")].map(([status, { length }]) => `${length}x ${status}`).join(", ");
  const authenticated = own.filter((call) => call.authenticated).length;
  if (authenticated < CALLS) {
    const errors = new Set(own.map(({ error }) => error).filter(Boolean));
    problems.push(`${name}: ${authenticated} of ${CALLS} calls were answered as the e2e user (${[statuses, ...errors].join("; ")})`);
  }
  const lists = [...new Set(own.filter((call) => call.listed).map(({ listed }) => listedText(listed)))].join("; ") || "nothing";
  return { name, identity, proof, lists, calls: own.length, p50, max: sorted.at(-1), statuses, authenticated, without };
}

function timingsText({ timings, calls, token, threads }) {
  if (!timings) return ["None were taken."];
  return [
    "From the request to the last byte, from the runner, spread over the window.",
    "",
    "| Way | Calls | p50 | Max | Each answer had | HTTP | Answered as the e2e user | Without a session |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...timings.map((way) => `| ${way.name} | ${way.calls} | ${seconds(way.p50)} | ${seconds(way.max)} | ${way.lists} | ${way.statuses} | ${way.authenticated} of ${way.calls} | ${way.without} |`),
    "",
    ...timings.map((way) => `- ${way.name}: as the ${way.identity}. Proof: ${way.proof}.`),
    `- The token of this run: ${token}.`,
    `- The ${OPEN_THREADS} threads that it opened, without a machine, so that status has something to list: ${threads}.`,
    "",
    "To compare, the incident of 2027-01-01 at 02:53 UTC: /threads 500 after 14.2 s, MCP status about 10 s. After it: /threads 200 in 1.45 s.",
    "",
    "| Call | Started | ms | HTTP | As the e2e user | Listed |",
    "| --- | --- | --- | --- | --- | --- |",
    ...calls.map((call) => `| ${call.name} | ${call.at} | ${call.ms} | ${call.status ?? "no answer"} | ${call.authenticated ? "Yes" : "No"} | ${call.listed ? listedText(call.listed) : "nothing"} |`),
  ];
}

function databaseText({ known, database }) {
  const lines = known
    ? [`- Migration ${MIGRATION}: ${known.migration ? `applied (${known.migration})` : "NOT applied"}. beat_worker skips rows that are locked: ${known.skips ? "yes" : "NO"}.`]
    : [];
  if (!database) return [...lines, "- The locks were not measured."];
  return [
    ...lines,
    `- Window: ${database.from} to ${database.to}, looked at ${database.samples} times, never more than ${database.longestGapMs} ms apart.`,
    `- In it: ${database.beats} heartbeats, written for ${database.machines} machines, and ${database.reviews} reviews.`,
    `- Heartbeats seen waiting for a review: ${database.beatsThatWaitedForAReview}. Reviews seen waiting for a heartbeat: ${database.reviewsThatWaitedForABeat}.`,
    `- Deadlocks in the whole database: ${database.deadlocks}.`,
    `- Heartbeats or reviews canceled by statement_timeout (57014): ${database.noneCanceled ? "none" : "NOT ruled out"}. The longest one seen ran for ${seconds(database.longestMs)}, and the limit is ${database.statementTimeoutMs ? seconds(database.statementTimeoutMs) : "unknown"}.`,
    `- lock_timeout of the website and the workers: ${database.lockTimeoutMs ? seconds(database.lockTimeoutMs) : "not set, so nothing of theirs ends by it"}.`,
    `- Transactions of the whole database: ${database.commits} committed, ${database.rollbacks} rolled back for any reason.`,
    "",
    "| Function | Calls | Mean | Longest seen |",
    "| --- | --- | --- | --- |",
    ...database.functions.map((one) => `| ${one.name} | ${one.calls} | ${one.meanMs === null ? "none" : `${one.meanMs} ms`} | ${one.longestSeenMs === null ? "too short to be seen" : `${one.longestSeenMs} ms`} |`),
    "",
    "Calls and mean are differences of pg_stat_statements. It has what is called from outside, so review_machines and record_machines count inside watch_machines, and beat_worker inside worker_beat and exchange_beat.",
    "",
    `Waits for a lock that were seen, of any request: ${database.waits.length}.`,
    ...(database.waits.length ? ["", "| Who waited | For | Times | Longest |", "| --- | --- | --- | --- |", ...waitRows(database.waits)] : []),
  ];
}

const waitRows = (waits) =>
  [...Map.groupBy(waits, (wait) => `${wait.what} | ${wait.for.toSorted().join(", ")}`)].map(
    ([pair, same]) => `| ${pair} | ${same.length} | ${Math.max(...same.map(({ ms }) => ms))} ms |`,
  );

const report = () =>
  [
    `### ${problems.length ? "Failed or incomplete: " : ""}signed-in timings, and locks of the database`,
    "",
    `${ORIGIN}, ${evidence.startedAt} to ${evidence.endedAt}`,
    ...(problems.length ? ["", "#### What failed or is missing", "", ...problems.map((problem) => `- ${problem}`)] : []),
    "",
    "#### Timings",
    "",
    ...timingsText(evidence),
    "",
    "#### Heartbeats and reviews of machines",
    "",
    ...databaseText(evidence),
  ].join("\n");

async function run() {
  const cookie = await attempt("Signing in as the e2e user", async () => (await signInAs(1, e2eToken())).join("; "));
  const known = await attempt("The database", facts);
  evidence.known = known;
  if (known && !known.migration) problems.push(`Migration ${MIGRATION} is not applied`);
  if (known && !known.skips) problems.push("beat_worker does not skip rows that are locked");
  if (known && !known.schema) problems.push("The database: pg_stat_statements is not installed");

  const token = cookie && known && (await attempt("The token of the bot", makeToken));
  try {
    const opened = (token && (await attempt("Opening threads to list", () => openThreads(token)))) || [];
    const ways = token ? waysOf(cookie, token, opened) : [];
    for (const way of ways) way.without = (await attempt(`${way.name} without a session`, () => stranger(way))) ?? "no answer";
    const before = known?.schema && (await attempt("The database", () => heartbeat(known.schema).then(() => counters(known.schema))));
    const stop = before && watch();
    const calls = [];
    const from = Date.now();
    for (let round = 1; round <= CALLS; round += 1) {
      for (const way of ways) calls.push(await measure(way));
      if (stop) await pause(Math.max(0, from + (round * WINDOW_MS) / CALLS - Date.now()));
    }
    if (ways.length) Object.assign(evidence, { calls, timings: ways.map((way) => summarize(way, calls)) });
    if (stop) {
      evidence.database = await attempt("The database", async () => {
        const seen = await stop();
        return judge(known, before, await counters(known.schema), seen, await machinesHeard(before.at));
      });
    }
  } finally {
    if (token) {
      evidence.threads = (await attempt("Canceling the threads", () => cancelThreads(token))) ?? "NOT all canceled. The next run cancels the rest";
      evidence.token = (await attempt("Removing the token", () => removeToken(token))) ?? "NOT deleted. It ends by itself within an hour";
    }
  }
}

await attempt("The check", run);
evidence.endedAt = new Date().toISOString();
evidence.problems = problems;
const text = report();
mkdirSync(FOLDER, { recursive: true });
writeFileSync(path.join(FOLDER, "measurements.json"), `${JSON.stringify(evidence, null, 2)}\n`);
writeFileSync(path.join(FOLDER, "measurements.md"), `${text}\n`);
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
for (const problem of problems) console.error(process.env.GITHUB_ACTIONS ? `::error::${problem}` : problem);
process.exit(problems.length ? 1 : 0);
