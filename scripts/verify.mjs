import { createHash, randomBytes, randomUUID } from "node:crypto";
import { call, E2E, expect, FINAL, issue, LOOK_MS, pause, publish, REPOSITORY, revoke, show, sql, viaMcp } from "./production.mjs";
import { checkRecipes } from "./verify-recipes.mjs";

const PROMPT = "List the top-level folders of this repository. Change nothing.";
const PATIENCE_MS = 20 * 60_000;
const HOT_LIMIT_S = 10;

async function finished(id, look) {
  const started = Date.now();
  for (let last = ""; Date.now() - started < PATIENCE_MS; ) {
    const thread = await look(id);
    if (thread.state !== last) console.log(`${id}: ${thread.state} after ${Math.round((Date.now() - started) / 1000)} s`);
    last = thread.state;
    if (last === "done") return thread.response;
    if (FINAL.includes(last)) throw new Error(`${id} ended as ${last}: ${thread.failure}`);
    await pause(LOOK_MS);
  }
  throw new Error(`${id} did not finish in time`);
}

const viaDatabase = (id) =>
  JSON.parse(
    sql("select json_build_object('state', state, 'response', response, 'failure', failure ->> 'message') from public.threads where id = :'id';", { id }),
  );

// From the reply to the first part of the answer that reached the database.
const firstAnswer = (id) =>
  Number(
    sql(
      `with replied as (select max(state_version) as version from public.thread_history where thread_id = :'id' and action = 'reply')
       select round(extract(epoch from min(p.created_at) - h.created_at)::numeric, 1)
       from replied
       join public.thread_history h on h.thread_id = :'id' and h.state_version = replied.version
       join public.thread_parts p on p.thread_id = :'id' and p.state_version > replied.version and p.part ->> 'type' <> 'data-message'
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
    await pause(LOOK_MS);
  }
  throw new Error(`The machine of ${id} did not stop when it was idle`);
}

async function bot() {
  const { thread_id: id } = await call("create_thread", { project: REPOSITORY, prompt: PROMPT });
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

async function printedBy(id, pattern) {
  const started = Date.now();
  for (;;) {
    const found = pattern.exec(recordOf(id).printed.join("\n"));
    if (found) return found;
    const { state, failure } = await viaMcp(id);
    expect(!FINAL.includes(state), `${id} ended as ${state} and never printed ${pattern}: ${failure}`);
    expect(Date.now() - started < PATIENCE_MS, `${id}: nothing printed ${pattern}`);
    await pause(2_000);
  }
}

// When and in which turn the agent got a message, and how often it did.
const deliveryOf = (id) =>
  JSON.parse(
    sql(
      `select json_build_object('at', delivered_at, 'version', delivered_version, 'times', (
         select count(*) from public.thread_parts p
         where p.thread_id = m.thread_id and p.part ->> 'type' = 'data-message' and p.part ->> 'id' = m.id::text))
       from public.thread_messages m where id = :'id';`,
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
2. sleep 30
3. sleep 100
4. sleep 100
A message with one more command arrives during 2. Run it as soon as you read it, only once, and then go on.
If you are told that your machine was lost, do not run any of these again. Run only: cat kept.txt said.txt
Then answer with the content of kept.txt and with the value that 1 printed after the word conversation, which is written nowhere but in this conversation. If you do not know one of them, say so and do not make it up.`;

const lostWorker = () =>
  rehearse("Rehearsal: the worker is killed", WAIT, async (id) => {
    const values = await printedBy(id, /disk ([0-9a-f]{16}) conversation ([0-9a-f]{16})/);
    const said = `said ${randomBytes(4).toString("hex")}`;
    const { message_id: message } = await call("reply", { thread_id: id, message: `Run this now, once: echo "${said}" | tee -a said.txt` });
    await printedBy(id, new RegExp(said));
    expect(deliveryOf(message).version === 2, `${id}: the message did not reach the first turn`);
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
    expect(printed.some((text) => text.trim() === `${values[1]}\n${said}`), `${id}: the files were not read again from the disk, or the message was done twice: ${printed.join("\n")}`);
    const { version, times } = deliveryOf(message);
    expect(version === 2 && times === 1, `${id}: the message was delivered ${times} times, last in turn ${version}`);
    expect(answer.includes(values[1]), `${id}: the answer lacks the content of the file: ${answer}`);
    expect(answer.includes(values[2]), `${id}: the conversation was lost: ${answer}`);
    publish("A killed worker was reported, and its thread recovered the same disk and conversation", [
      `Thread ${id} on ${machine}: ${actions}`, `First turn: ${values[0]}`, `Message read before the loss, and ${times} time in all: ${said}`, `Answer after the recovery: ${answer}`, `status.machine: ${report}`,
    ].join("\n"));
  });

// The agent can only know the result by running the command, because the message does not contain it.
function extraCommand() {
  const seed = randomBytes(8).toString("hex");
  const result = `extra ${createHash("sha256").update(seed).digest("hex").slice(0, 16)}`;
  return { result, message: `Run this now, once, and add what it prints to your answer: echo "extra $(printf %s ${seed} | sha256sum | cut -c1-16)"` };
}

const undelivered = async (id) => (await viaMcp(id)).undelivered_messages.map(({ message_id }) => message_id);

const BUSY = `This is a check of messages that arrive while you work. Run these as separate Bash commands, in this order and one at a time:
1. echo "started $(openssl rand -hex 8)"
2. sleep 40
3. sleep 40
4. sleep 40
Two messages arrive meanwhile. Do what each one asks as soon as you read it, then finish the list. Then answer with everything that echo printed.`;

const midTurn = () =>
  rehearse("Rehearsal: a message arrives while the agent works", BUSY, async (id) => {
    const early = extraCommand();
    const first = await call("reply", { thread_id: id, message: early.message });
    expect(first.state === "queued" && first.message_state === "waiting", `${id}: a queued thread answered ${JSON.stringify(first)}`);
    expect((await undelivered(id)).includes(first.message_id), `${id}: status does not show the waiting message`);

    await printedBy(id, /started [0-9a-f]{16}/);
    const late = extraCommand();
    const sent = { thread_id: id, message: late.message, idempotency_key: randomUUID() };
    const second = await call("reply", sent);
    expect(second.state === "running" && second.state_version === 2, `${id}: the reply changed the turn: ${JSON.stringify(second)}`);
    const listed = await undelivered(id);
    expect(second.message_state === "delivered" || listed.includes(second.message_id) || deliveryOf(second.message_id).at, `${id}: status hides a waiting message`);
    const again = await call("reply", sent);
    expect(again.message_id === second.message_id, `${id}: the same idempotency_key stored a second message`);

    await printedBy(id, new RegExp(late.result));
    const during = await viaMcp(id);
    expect(during.state === "running" && during.state_version === 2, `${id}: its turn had ended when the message was done: ${during.state}`);
    const answer = await finished(id, viaMcp);
    const { actions, printed } = recordOf(id);
    expect(actions === "create start finish", `${id}: the messages did not stay in one turn: ${actions}`);
    for (const [{ message_id: message }, { result }] of [[first, early], [second, late]]) {
      const { version, times } = deliveryOf(message);
      expect(version === 2 && times === 1, `${id}: ${message} was delivered ${times} times, in turn ${version}`);
      expect(printed.filter((text) => text.includes(result)).length === 1, `${id}: ${result} was not printed exactly once`);
      expect(answer.includes(result), `${id}: the answer lacks ${result}: ${answer}`);
    }
    expect(!(await undelivered(id)).length, `${id}: status still shows undelivered messages`);
    publish("A message sent while the thread ran was read and done in that same turn", [
      `Thread ${id}: ${actions}`, `Sent while queued: ${first.message_state}, then done: ${early.result}`,
      `Sent while running: ${second.message_state}, delivered at ${deliveryOf(second.message_id).at}, then done: ${late.result}`, `Answer: ${answer}`,
    ].join("\n"));
  });

// Its last step is a command, so no agent is left to read what arrives then.
const TAIL = { runsOn: "ec2-small", setup: [], desktop: false, steps: [{ agent: "" }, { run: "sleep 40" }], artifacts: [] };

const afterTurn = () =>
  rehearse("Rehearsal: the turn ends before a message is read", "Answer only with: ready. Use no tools.", async (id) => {
    sql("update public.threads set workflow = :'workflow'::jsonb where id = :'id';", { id, workflow: JSON.stringify(TAIL) });
    const started = Date.now();
    while (sql("select state = 'running' and workflow_step = 1 from public.threads where id = :'id';", { id }) !== "t") {
      expect(Date.now() - started < PATIENCE_MS, `${id}: its last step never ran`);
      await pause(2_000);
    }
    const { message, result } = extraCommand();
    const sent = await call("reply", { thread_id: id, message });
    expect(sent.message_state === "waiting", `${id}: a message was read with no agent at work: ${JSON.stringify(sent)}`);
    const answer = await finished(id, viaMcp);
    const { actions } = recordOf(id);
    const { version, times } = deliveryOf(sent.message_id);
    expect(actions === "create start finish reply start finish", `${id}: the message did not start one more turn: ${actions}`);
    expect(version === 5 && times === 1, `${id}: the message was delivered ${times} times, in turn ${version}`);
    expect(answer.includes(result), `${id}: the answer lacks ${result}: ${answer}`);
    publish("A message that came too late for its turn started the next one by itself", [`Thread ${id}: ${actions}`, `Answer: ${answer}`].join("\n"));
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
  const results = await Promise.allSettled([bot(), composer(), outOfMemory(), lostWorker(), midTurn(), afterTurn(), checkRecipes()]);
  console.log(`::notice::New machines now: work started after ${newMachines()} s, the median of the last 3`);
  const problems = results.flatMap(({ reason, value }) => (reason ? [reason.message] : (value ?? [])));
  for (const problem of problems) {
    console.log(`::error::${problem.replaceAll("\n", " | ")}`);
    process.exitCode = 1;
  }
} finally {
  revoke();
}
