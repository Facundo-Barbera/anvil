import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync } from "node:fs";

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

function expect(met, what) {
  if (!met) throw new Error(what);
}

function publish(title, evidence) {
  show(title, evidence);
  console.log(`::notice::${title}: ${evidence.replaceAll("%", "%25").replaceAll("\n", " | ")}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${title}\n\n\`\`\`\n${evidence}\n\`\`\`\n`);
  }
}

// What happened to a thread, and what its commands printed, read from the database and not from the agent's answer.
const recordOf = (id) =>
  JSON.parse(
    sql(
      `select json_build_object(
         'actions', (select string_agg(action, ' ' order by state_version) from public.thread_history where thread_id = :'id'),
         'losses', (select coalesce(json_agg(detail -> 'failure' ->> 'message' order by state_version), '[]')
           from public.thread_history where thread_id = :'id' and detail -> 'failure' ->> 'code' = 'machine_lost'),
         'printed', (select coalesce(json_agg(coalesce(part ->> 'output', part ->> 'errorText') order by state_version, seq), '[]')
           from public.thread_parts where thread_id = :'id' and coalesce(part ->> 'output', part ->> 'errorText') is not null),
         'machines', (select coalesce(json_agg(json_build_object('id', id, 'started_at', started_at)), '[]')
           from public.machines where thread_id = :'id'));`,
      { id },
    ),
  );

// A thread without a project, on a machine of its own that nothing else uses.
async function rehearse(title, prompt, check) {
  const { thread_id: id } = await call("create_thread", { title, prompt });
  console.log(`${title}: ${id}`);
  try {
    await check(id);
  } finally {
    const { state } = await viaMcp(id);
    if (!FINAL.includes(state)) await call("cancel", { thread_id: id, reason: "The rehearsal ended" });
  }
}

const EVENTS = "/sys/fs/cgroup/system.slice/anvil-worker.service/memory.events";
const EXHAUST = `This is a rehearsal on a machine made only for it, so running out of memory is what we want here.
Run this exact command once with Bash and wait for it. The kernel will kill tail, and the rest of the line will still run:
tail /dev/zero; echo "tail ended with $?"; grep '^oom_kill ' ${EVENTS}
Then answer with what it printed.`;

const outOfMemory = () =>
  rehearse("Rehearsal: a command runs out of memory", EXHAUST, async (id) => {
    await finished(id, viaMcp);
    const before = recordOf(id);
    const printed = before.printed.join("\n");
    expect(/tail ended with 137/.test(printed), `${id}: tail was not killed: ${printed}`);
    expect(/oom_kill [1-9]/.test(printed), `${id}: the kernel counted no kill for lack of memory: ${printed}`);
    expect(before.actions === "create start finish", `${id}: the turn was interrupted: ${before.actions}`);
    await call("reply", { thread_id: id, message: "What exit status did tail end with? Answer with the number only." });
    const answer = await finished(id, viaMcp);
    const after = recordOf(id);
    expect(answer.includes("137"), `${id}: the conversation did not go on: ${answer}`);
    expect(JSON.stringify(after.machines) === JSON.stringify(before.machines), `${id}: its machine started again`);
    publish("A command killed for lack of memory left the worker and the thread working", [
      `Thread ${id} on ${after.machines[0].id}: ${after.actions}`, printed.trim(), `Follow-up answered: ${answer}`,
    ].join("\n"));
  });

const WAIT = `This is a rehearsal on a machine made only for it. The machine will be lost while you work, and will start again.
Run these as separate Bash commands, in this order and one at a time:
1. openssl rand -hex 8 > kept.txt; echo "disk $(cat kept.txt) conversation $(openssl rand -hex 8)"
2. sleep 100
3. sleep 100
If you are told that your machine was lost, do not run 1, 2 or 3 again. Run only: cat kept.txt
Then answer with the content of kept.txt and with the value that 1 printed after the word conversation, which is written nowhere but in this conversation. If you do not know one of them, say so and do not make it up.`;

const lostWorker = () =>
  rehearse("Rehearsal: the worker is killed", WAIT, async (id) => {
    const started = Date.now();
    let values = null;
    while (!values) {
      expect(Date.now() - started < PATIENCE_MS, `${id}: the first command never ran`);
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      values = /disk ([0-9a-f]{16}) conversation ([0-9a-f]{16})/.exec(recordOf(id).printed.join("\n"));
    }
    const machine = sql("update public.machines set crash_requested = true where thread_id = :'id' and state = 'running' returning id;", { id });
    expect(machine, `${id}: it had no running machine to lose`);
    const answer = await finished(id, viaMcp);
    const { actions, losses, machines, printed } = recordOf(id);
    const { machine: report } = await viaMcp(id);
    expect(actions === "create start requeue start finish", `${id}: it did not recover once: ${actions}`);
    expect(/signal, killed KILL/.test(losses[0]), `${id}: the report does not say how the worker ended: ${losses[0]}`);
    expect(report?.includes("Lost at") && report.includes("killed KILL"), `${id}: status does not show the loss: ${report}`);
    expect(machines.length === 1 && machines[0].id === machine, `${id}: it did not go on with the same machine and disk`);
    expect(printed.filter((text) => text.includes("disk ")).length === 1, `${id}: it started over`);
    expect(printed.some((text) => text.trim() === values[1]), `${id}: the file was not read again from the disk`);
    expect(answer.includes(values[1]), `${id}: the answer lacks the content of the file: ${answer}`);
    expect(answer.includes(values[2]), `${id}: the conversation was lost: ${answer}`);
    publish("A killed worker was reported, and its thread recovered the same disk and conversation", [
      `Thread ${id} on ${machine}: ${actions}`, `First turn: ${values[0]}`, `Answer after the recovery: ${answer}`, `status.machine: ${report}`,
    ].join("\n"));
  });

issue();
try {
  const { repositories } = await call("list_available_repos", {});
  console.log(`The GitHub App can see ${repositories.length} repositories`);
  const wanted = process.env.REGISTER_ALL === "true" ? repositories.map(({ repository }) => repository) : [REPOSITORY];
  for (const repository of wanted) await call("register_project", { repository });
  const after = (await call("list_available_repos", {})).repositories;
  console.log(`${after.filter(({ project }) => project).length} of them are projects`);
  console.log(`::notice::New machines before this run: work started after ${newMachines()} s, the median of the last 3`);
  const results = await Promise.allSettled([bot(), composer(), outOfMemory(), lostWorker()]);
  console.log(`::notice::New machines now: work started after ${newMachines()} s, the median of the last 3`);
  for (const { reason } of results.filter(({ status }) => status === "rejected")) {
    console.log(`::error::${reason.message}`);
    process.exitCode = 1;
  }
} finally {
  revoke();
}
