import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { CHECKS, isChosen, markFailed, runsAll, sayHowToRepeat } from "./checks.mjs";
import { BOT, call, E2E, E2E_ID, expect, FINAL, issue, KEEP_MACHINE, LET_MACHINE_GO, LOOK_MS, pause, publish, REPOSITORY, revoke, show, sql, stateOf, TEST_PEOPLE, viaMcp } from "./production.mjs";
import { checkModels, expectUsed, usedBy as modelsOf } from "./verify-models.mjs";
import { checkRecipes, PICTURES } from "./verify-recipes.mjs";

const PROMPT = "List the top-level folders of this repository. Change nothing.";
const READY = "Answer only with: ready. Use no tools.";
const PATIENCE_MS = 20 * 60_000;
const HOT_LIMIT_S = 10;

sayHowToRepeat("verify");
// What failed, with the names of the checks that have to run again.
const failures = [];

async function finished(id, look) {
  const started = Date.now();
  for (let last = ""; Date.now() - started < PATIENCE_MS; ) {
    const now = stateOf(id);
    if (now !== last) console.log(`${id}: ${now} after ${Math.round((Date.now() - started) / 1000)} s`);
    last = now;
    if (FINAL.includes(now)) {
      const { state, response, failure } = await look(id);
      if (state === "done") return response;
      throw new Error(`${id} ended as ${state}: ${failure}`);
    }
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

// Checks that share a thread, and so its machine. Each one has its turn, also after one that failed. What that one left
// running ends first. If it does not, the thread is canceled, and the rest fails at once instead of waiting for it.
async function oneAfterAnother(id, checks) {
  for (const [name, check] of checks.filter(([name]) => isChosen(name))) {
    const fail = ({ message }) => failures.push({ names: [name], message });
    await check(id).catch(async (error) => {
      fail(error);
      await finished(id, viaMcp).catch(() => {});
      if (!FINAL.includes(stateOf(id))) await call("cancel", { thread_id: id, reason: "A rehearsal did not end" }).catch(fail);
    });
  }
}

// What a check of a shared thread reads back begins after this.
const versionOf = (id) => Number(sql("select state_version from public.threads where id = :'id';", { id }));

const keep = (id) => sql(KEEP_MACHINE, { id });
const letGo = (id) => sql(LET_MACHINE_GO, { id });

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

async function machineIs(id, wanted) {
  const started = Date.now();
  while (Date.now() - started < PATIENCE_MS) {
    const [machine, state] = sql("select id, state from public.machines where thread_id = :'id' order by started_at desc limit 1;", { id }).split("|");
    if (state === wanted) return machine;
    await pause(LOOK_MS);
  }
  throw new Error(`The machine of ${id} was not ${wanted} in time`);
}

// An idle machine is deleted after 10 minutes, with no clock moved. One whose turn did not save starts again before that, only to save.
// The database hears of a start up to a minute later, so the start is compared with the end of the turn and not with an earlier look.
async function savedAndGone(id) {
  const machine = await machineIs(id, "destroyed");
  const startedAgain = sql(
    `select m.started_at > (select max(h.created_at) from public.thread_history h where h.thread_id = m.thread_id and h.to_state in ('done', 'failed', 'canceled'))
     from public.machines m where m.id = :'machine';`,
    { machine },
  );
  expect(startedAgain === "f", `${id}: its machine started again to save its work, so the turn had not saved it`);
  return machine;
}

// How the last start only to save ended, if it was after the last turn.
const saveOf = (id) =>
  JSON.parse(
    sql(
      `select json_build_object('at', m.save_tried_at, 'error', m.save_error)
       from public.machines m join public.threads t on t.id = m.thread_id
       where t.id = :'id' and m.save_tried_at > t.updated_at order by m.started_at desc limit 1;`,
      { id },
    ) || "{}",
  );

async function savedByItself(id) {
  for (const started = Date.now(); Date.now() - started < PATIENCE_MS; await pause(LOOK_MS)) {
    const { at, error } = saveOf(id);
    if (at && error === null) return at;
  }
  throw new Error(`${id}: the current worker did not save what an earlier one could not. The last try said: ${saveOf(id).error}`);
}

// Leaves the notice of a machine whose saves failed, as the cleanup does, and waits until anvil has handled it.
async function handledNotice(id) {
  sql("select public.add_notice(:'id', 'save_failed');", { id });
  try {
    for (const started = Date.now(); Date.now() - started < PATIENCE_MS; await pause(LOOK_MS)) {
      const handled = sql("select recipient || ' ' || (emailed_at is not null) from public.notices where thread_id = :'id' and recipient is not null;", { id });
      if (handled) return handled;
    }
    throw new Error(`${id}: its notice was never handled`);
  } finally {
    // The work was saved, so the notice is not true and must not stay on the page of the machines.
    sql("delete from public.notices where thread_id = :'id' and kind = 'save_failed';", { id });
  }
}

async function bot() {
  const { thread_id: id } = await call("create_thread", { project: REPOSITORY, prompt: PROMPT, model: "sonnet" });
  keep(id);
  try {
    show(`Bot thread ${id}`, await finished(id, viaMcp));
    showStart(id);
    await oneAfterAnother(id, OF_BOT);
  } finally {
    letGo(id);
  }
}

async function hotFollowUp(id) {
  const hot = await followUp(id, "Hot follow-up");
  if (hot > HOT_LIMIT_S) throw new Error(`The hot follow-up took ${hot} s, more than ${HOT_LIMIT_S} s`);
}

// The machine is deleted here because it was idle for 10 minutes, and the next message gets the saved work on another one. That one
// goes as soon as the thread is settled.
async function settling(id) {
  const first = await savedAndGone(id);
  await followUp(id, "Follow-up after the idle machine was deleted");
  const settled = [await call("settle", { thread_id: id }), await call("settle", { thread_id: id }), await viaMcp(id)];
  const back = [await call("unsettle", { thread_id: id }), await viaMcp(id)];
  await call("settle", { thread_id: id });
  const second = await machineIs(id, "destroyed");
  await followUp(id, "Follow-up after the thread was settled");
  const machines = recordOf(id).machines.map((machine) => machine.id);
  publish("An idle machine and the one of a settled thread were deleted, and the work went on with others", `Thread ${id}: ${machines.join(", ")}`);
  expect(new Set([first, second]).size === 2 && machines.length === 3, `${id}: it did not go on with new machines: ${machines.join(", ")}`);
  const after = await viaMcp(id);
  const found = [settled, back, [after]].map((all) => all.map((thread) => thread.settled).join(" "));
  publish("A bot settles a thread and brings it back", `After settle, twice, and in status: ${found[0]}. After unsettle: ${found[1]}. After a message to it when it was settled: ${found[2]}`);
  expect(found.join() === "true true true,false false,false", `${id}: settle and unsettle did not do what they say`);
}

// A thread that works cannot be put away.
async function refusedWhileItWorks(id) {
  const refusal = await call("settle", { thread_id: id }).then(() => null, ({ message }) => message);
  publish("A bot cannot settle a thread that works", refusal ?? "It was settled");
  expect(refusal?.includes("state does not allow this"), `${id}: settle was not refused while it worked: ${refusal}`);
}

// The same call the composer makes for a person, here the e2e user. It is the one thread here that is not marked as a
// test, which the database does by itself for that user, so the mark is taken off: its notices go the way of a real one.
// Only their address is replaced, before it has any. It is a rehearsal, which keeps it out of the list of that user and
// changes nothing about its notices.
async function composer() {
  const id = sql(
    `begin;
select id from public.create_thread(p_prompt => :'prompt', p_profile => 'code', p_model => 'sonnet', p_access => 'write',
       p_delivery => '{}', p_repository => :'repository',
       p_project_id => (select id from public.projects where repository = :'repository' and owner_id = ${E2E_ID} limit 1)) \\gset
update public.threads set rehearsed_recipient = 'delivered@resend.dev', is_rehearsal = true, is_test = false where id = :'id';
select :'id';
commit;`,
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
  const handled = await handledNotice(id);
  expect(handled === "owner true", `${id}: the notice of a real thread did not select the owner, or was not sent: ${handled}`);
  publish("The notice of a real thread selects the owner and is sent", `Thread ${id}, not marked as a test: recipient owner, accepted by Resend. Only the address was replaced, by delivered@resend.dev`);
}

// What happened to a thread since one of its versions, and what its commands printed, read from the database and not from
// the agent's answer. The machines are all it ever had.
const recordOf = (id, since = 0) =>
  JSON.parse(
    sql(
      `select json_build_object(
         'actions', (select string_agg(action, ' ' order by state_version) from public.thread_history where thread_id = :'id' and state_version > :'since'::int),
         'losses', (select coalesce(json_agg(detail -> 'failure' ->> 'message' order by state_version), '[]')
           from public.thread_history where thread_id = :'id' and state_version > :'since'::int and detail -> 'failure' ->> 'code' = 'machine_lost'),
         'printed', (select coalesce(json_agg(coalesce(part ->> 'output', part ->> 'errorText') order by state_version, seq), '[]')
           from public.thread_parts where thread_id = :'id' and state_version > :'since'::int and coalesce(part ->> 'output', part ->> 'errorText') is not null),
         'machines', (select coalesce(json_agg(json_build_object('id', id)), '[]')
           from public.machines where thread_id = :'id'));`,
      { id, since },
    ),
  );

async function printedBy(id, pattern, since) {
  const started = Date.now();
  for (;;) {
    const found = pattern.exec(recordOf(id, since).printed.join("\n"));
    if (found) return found;
    const { state, failure } = viaDatabase(id);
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

// A thread on a machine of its own that no other rehearsal uses, and without a project unless one is given. It uses Sonnet,
// which costs half of the default: only what tests a model names another one in `more`.
async function rehearse(title, prompt, check, more = {}) {
  const { thread_id: id } = await call("create_thread", { title, prompt, model: "sonnet", ...more });
  await watch(title, id, check);
}

async function watch(title, id, check) {
  console.log(`${title}: ${id}`);
  keep(id);
  try {
    await check(id);
  } finally {
    const { state } = await viaMcp(id);
    if (!FINAL.includes(state)) await call("cancel", { thread_id: id, reason: "The rehearsal ended" });
    letGo(id);
  }
}

const keptOf = async (id, name) => {
  const { artifacts } = await call("artifacts", { thread_id: id });
  const file = artifacts.find((artifact) => artifact.name === name);
  expect(file, `${id}: ${name} was not kept: ${JSON.stringify(artifacts.map((artifact) => artifact.name))}`);
  return { file, bytes: Buffer.from(await (await fetch(file.url)).arrayBuffer()) };
};

// What a turn runs without an agent. Nothing shows what a command printed unless it failed, so the last step leaves it in a
// file that the thread keeps.
const withCommands = (artifact, ...commands) => ({ ...ALONE, steps: commands.map((run) => ({ run })), artifacts: [artifact] });

// The next turn of a thread that has no agent. Nobody would read its message, and an unread message starts turn after turn,
// so it counts as read by the turn before.
function runCommands(id, workflow) {
  const since = versionOf(id);
  sql(
    `begin;
     update public.threads set workflow = :'workflow'::jsonb, workflow_step = 0 where id = :'id';
     select id from public.send_message(:'id', 'Run the commands of the next check.', 'bot', (select bot_id from public.threads where id = :'id'));
     update public.thread_messages set delivered_at = clock_timestamp(), delivered_version = sent_version - 1 where thread_id = :'id' and delivered_at is null;
     commit;`,
    { id, workflow: JSON.stringify(workflow) },
  );
  return since;
}

const EVENTS = "/sys/fs/cgroup/system.slice/anvil-worker.service/memory.events";
const EXHAUST = `tail /dev/zero; echo "tail ended with $?"; grep '^oom_kill ' ${EVENTS}`;
// Another one after each start of a machine. The database hears of a start up to a minute later, so it cannot tell so soon.
const BOOT = "cat /proc/sys/kernel/random/boot_id";

async function outOfMemory(id) {
  const since = runCommands(id, withCommands("memory.txt", `{ ${EXHAUST}; } > memory.txt 2>&1`, `echo "the next step ran" >> memory.txt; ${BOOT} >> memory.txt`));
  await finished(id, viaMcp);
  const before = recordOf(id, since);
  const printed = (await keptOf(id, "memory.txt")).bytes.toString();
  expect(/tail ended with 137/.test(printed), `${id}: tail was not killed: ${printed}`);
  expect(/oom_kill [1-9]/.test(printed), `${id}: the kernel counted no kill for lack of memory: ${printed}`);
  expect(/the next step ran/.test(printed), `${id}: the worker did not go on with its next step: ${printed}`);
  expect(before.actions === "reply start finish", `${id}: the turn was interrupted: ${before.actions}`);
  runCommands(id, withCommands("later.txt", `cp memory.txt later.txt; ${BOOT} >> later.txt`));
  await finished(id, viaMcp);
  const after = recordOf(id, since);
  const later = (await keptOf(id, "later.txt")).bytes.toString();
  expect(later.startsWith(printed), `${id}: the next turn did not go on with the same files`);
  const boot = /** @type {string} */ (printed.trim().split("\n").at(-1));
  expect(/^[0-9a-f-]{36}$/.test(boot) && later.slice(printed.length).trim() === boot, `${id}: its machine started again: ${later}`);
  publish("A command killed for lack of memory left the worker and the thread working", [
    `Thread ${id} on ${after.machines[0].id}: ${after.actions}`, printed.trim(),
  ].join("\n"));
}

const FIGURES = /Last figures, at \S+: \d+ of \d+ MB of memory free, \d+ of \d+ MB of disk free, load [\d.]+ on \d+ CPUs, biggest processes \S+ \d+ MB/;
const TMP = 'stat -f -c "tmp is on %T" /tmp';
const ON_DISK = /tmp is on xfs/;

function lose(id, what) {
  const machine = sql("update public.machines set crash_requested = :'what' where thread_id = :'id' and state = 'running' returning id;", { id, what });
  expect(machine, `${id}: it had no running machine to lose`);
  return machine;
}

// Loses the worker or the machine during the second of two commands. A turn that lost its machine begins again with its
// first step, which then finds on the disk what it wrote before, and the second one does not wait again.
async function lostDuringCommands(id, what) {
  const file = `${what}.txt`;
  const since = runCommands(id, withCommands(file,
    `if [ -e ${file} ]; then { echo "after $(sed -n 's/^disk //p' ${file})"; ${TMP}; } >> ${file}; else echo "disk $(openssl rand -hex 8)" > ${file}; sync; fi`,
    `grep -q '^after' ${file} || sleep 600`,
  ));
  for (const started = Date.now(); ; await pause(2_000)) {
    const [state, step] = sql("select state, workflow_step from public.threads where id = :'id';", { id }).split("|");
    if (state === "running" && step === "1") break;
    expect(!FINAL.includes(state), `${id}: it ended as ${state} before it could lose anything`);
    expect(Date.now() - started < PATIENCE_MS, `${id}: its second step was not seen in time: state ${state}, workflow_step ${step}`);
  }
  const machine = lose(id, what);
  await finished(id, viaMcp);
  const { actions, losses, machines } = recordOf(id, since);
  const { machine: report } = await viaMcp(id);
  const printed = (await keptOf(id, file)).bytes.toString();
  const evidence = [`Thread ${id} on ${machine}: ${actions}`, `On its disk: ${printed.trim()}`, `status.machine: ${report}`].join("\n");
  show(`What is known about the loss of the ${what}`, evidence);
  expect(actions === "reply start requeue start finish", `${id}: it did not recover once: ${actions}`);
  expect(machines.length === 1 && machines[0].id === machine, `${id}: it did not go on with the same machine and disk`);
  expect(FIGURES.test(losses[0]), `${id}: the loss lacks the last figures: ${losses[0]}`);
  expect(/^disk ([0-9a-f]{16})\nafter \1\n/.test(printed), `${id}: the disk was lost: ${printed}`);
  return { machine, loss: losses[0], report, printed, evidence };
}

async function lostWorker(id) {
  const { loss, report, evidence } = await lostDuringCommands(id, "worker");
  expect(/signal, killed KILL/.test(loss), `${id}: the report does not say how the worker ended: ${loss}`);
  expect(report?.includes("Lost at") && report.includes("killed KILL"), `${id}: status does not show the loss: ${report}`);
  expect(/Cause: Unknown\. EC2 state: running/.test(report), `${id}: nothing proves who killed the worker, but status says: ${report}`);
  publish("A killed worker was reported, and its thread recovered the same disk", evidence);
}

// The whole machine goes off without a word, so anvil has only the last figures, EC2 and the log on the disk.
async function lostMachine(id) {
  const { machine, loss, report, printed, evidence } = await lostDuringCommands(id, "machine");
  expect(/during step 2/.test(loss), `${id}: the loss lacks the last step: ${loss}`);
  expect(/Cause: The machine was turned off from inside\. EC2 state: (stopping|stopped), Client\.InstanceInitiatedShutdown/.test(report), `${id}: status lacks the state and reason of EC2: ${report}`);
  expect(/Its log ended at \S+Z\. Last kernel lines of its log: \[/.test(report), `${id}: the log of the earlier start was not read: ${report}`);
  expect(ON_DISK.test(printed), `${id}: /tmp is not on the disk after the machine started again: ${printed}`);
  publish("A machine that was turned off left its last figures, its state in EC2 and its log", evidence);
  await savedAndGone(id);
  publish("The work of a machine that was turned off was saved", `Thread ${id} on ${machine}: it was deleted when it was idle and did not start again to save`);
  const handled = await handledNotice(id);
  expect(handled === "nobody false", `${id}: the notice of a test was emailed: ${handled}`);
  publish("The notice of a test is emailed to nobody", `Thread ${id}, marked as a test: its notice was handled with recipient nobody, and no email was sent`);
}

const WAIT = `This is a rehearsal on a machine made only for it, so running out of memory is what we want here. The machine will also be lost while you work, and will start again.
Run these as separate Bash commands, in this order and one at a time:
1. ${EXHAUST}
2. openssl rand -hex 8 > kept.txt; echo "disk $(cat kept.txt) conversation $(openssl rand -hex 8)"
3. sleep 30
4. sleep 100
5. sleep 100
The kernel will kill tail in 1, and the rest of its line will still run. A message with one more command arrives during 3. Run it as soon as you read it, only once, and then go on.
If you are told that your machine was lost, do not run any of these again. Run only: cat kept.txt said.txt
Then answer with the content of kept.txt, with the exit status that 1 printed for tail, and with the value that 2 printed after the word conversation, which is written nowhere but in this conversation. If you do not know one of them, say so and do not make it up.`;

// What only an agent can lose: its conversation, and that it read a message. It is the last check of its thread, because
// it breaks the machine.
async function keptConversation(id) {
  const since = versionOf(id);
  const turn = since + 2;
  await ask(id, WAIT);
  const values = await printedBy(id, /disk ([0-9a-f]{16}) conversation ([0-9a-f]{16})/, since);
  const first = recordOf(id, since);
  expect(first.printed.some((text) => /tail ended with 137/.test(text)) && first.actions === "reply start", `${id}: the agent did not go on after a command that the kernel killed: ${first.actions}, ${first.printed.join("\n")}`);
  const said = `said ${randomBytes(4).toString("hex")}`;
  const { message_id: message } = await call("reply", { thread_id: id, message: `Run this now, once: echo "${said}" | tee -a said.txt` });
  await printedBy(id, new RegExp(said), since);
  expect(deliveryOf(message).version === turn, `${id}: the message did not reach the first turn`);
  const machine = lose(id, "worker");
  const answer = await finished(id, viaMcp);
  const { actions, machines, printed } = recordOf(id, since);
  expect(actions === "reply start requeue start finish", `${id}: it did not recover once: ${actions}`);
  expect(machines.length === first.machines.length && machines.some((one) => one.id === machine), `${id}: it did not go on with the same machine and disk`);
  expect(printed.filter((text) => text.includes("disk ")).length === 1, `${id}: it started over`);
  expect(printed.some((text) => text.trim() === `${values[1]}\n${said}`), `${id}: the files were not read again from the disk, or the message was done twice: ${printed.join("\n")}`);
  const { version, times } = deliveryOf(message);
  expect(version === turn && times === 1, `${id}: the message was delivered ${times} times, last in turn ${version}`);
  expect(answer.includes(values[1]), `${id}: the answer lacks the content of the file: ${answer}`);
  expect(answer.includes("137") && answer.includes(values[2]), `${id}: the conversation was lost: ${answer}`);
  publish("An agent went on after a killed command and a killed worker, with its conversation and without a message twice", [
    `Thread ${id} on ${machine}: ${actions}`, `First turn: ${values[0]}`, `Message read before the loss, and ${times} time in all: ${said}`, `Answer after the recovery: ${answer}`,
  ].join("\n"));
}

// Rehearsals whose work an earlier worker could not save. The cleanup tries again with the current one, which may have
// saved them already. Then one more turn has to save too.
async function saveEarlier() {
  const ids = sql(
    `update public.threads t set keeps_machine = true from public.clients c
     where c.id = t.client_id and c.name = :'bot' and c.is_test and c.owner_id = ${E2E_ID} and t.state = 'done'
       and exists (select 1 from public.machines m where m.thread_id = t.id and m.state <> 'destroyed' and (m.save_tried_at > t.updated_at
         or exists (select 1 from public.notices n where n.thread_id = t.id and n.state_version = t.state_version and n.kind = 'save_failed')))
     returning t.id;`,
    { bot: BOT, e2e: E2E },
  ).split("\n").filter(Boolean);
  if (!ids.length) return [];
  /** @type {{ status: string, value?: string, reason?: Error }[]} */
  const results = await Promise.allSettled(
    ids.map(async (id) => {
      const at = await savedByItself(id);
      await machineIs(id, "destroyed");
      await call("reply", { thread_id: id, message: READY, model: "sonnet" });
      await finished(id, viaMcp);
      await savedAndGone(id);
      return `saved by itself at ${at}, and again after one more turn`;
    }),
  );
  ids.forEach(letGo);
  publish("Earlier rehearsals whose saves had failed 3 times", ids.map((id, index) => `${id}: ${results[index].reason?.message ?? results[index].value}`).join("\n"));
  return results.flatMap(({ reason }) => (reason ? [reason.message] : []));
}

// Every thread and run of a test person is marked, but the thread like the composer, and no other is. The ids of those with
// a wrong mark are in the error, and nothing else of them, because this log is public.
async function marks() {
  const [marked, missed, mistaken, wrong] = sql(
    `select count(*) filter (where of_test and is_test), count(*) filter (where of_test and not is_test), count(*) filter (where is_test and not of_test),
       string_agg(id::text, ', ') filter (where is_test <> of_test)
     from (select t.id, t.is_test, u.email in ${TEST_PEOPLE} and t.rehearsed_recipient is null as of_test
       from public.threads t join public.people u on u.user_id = t.owner_id) as made;`,
  ).split("|");
  publish("Threads marked as tests", `Marked: ${marked}. Tests without the mark: ${missed}. Marked, but made by someone else: ${mistaken}`);
  expect(missed === "0" && mistaken === "0", `The marks of the tests are wrong: ${wrong}`);
  // Flows shows a person only runs without the mark, and a test person only those with it.
  const [tests, unmarked, taken, wrongRuns] = sql(
    `select count(*) filter (where of_test and is_test), count(*) filter (where of_test and not is_test), count(*) filter (where is_test and not of_test),
       string_agg(id::text, ', ') filter (where is_test <> of_test)
     from (select r.id, r.is_test, u.email in ${TEST_PEOPLE} as of_test
       from public.recipe_runs r join public.people u on u.user_id = r.owner_id) as made;`,
  ).split("|");
  publish("Recipe runs marked as tests", `Marked: ${tests}. Tests without the mark: ${unmarked}. Marked, but made by someone else: ${taken}`);
  expect(unmarked === "0" && taken === "0", `The marks of the recipe runs are wrong: ${wrongRuns}`);
}

// The list of the owner, as the website reads it. Only counts, because this log is public.
const ownersList = () =>
  JSON.parse(
    sql(
      `with listed as (
         select t.*, public.place(t) as place, public.unread(t) as unread from public.threads t
         join public.people u on u.user_id = t.owner_id where u.email not in ${TEST_PEOPLE} and public.place(t) in ('current', 'snoozed', 'settled')
       )
       select json_build_object('at', clock_timestamp(), 'all', count(*), 'current', count(*) filter (where place = 'current'),
         'snoozed', count(*) filter (where place = 'snoozed'), 'settled', count(*) filter (where place = 'settled'),
         'without a project', count(*) filter (where place = 'current' and project_id is null),
         'working', count(*) filter (where place = 'current' and state in ('queued', 'running')),
         'waiting', count(*) filter (where place = 'current' and state = 'waiting'),
         'failed', count(*) filter (where place = 'current' and state = 'failed'),
         'unread', count(*) filter (where place = 'current' and unread)) from listed;`,
    ),
  );

const inWords = (counts) => Object.entries(counts).flatMap(([name, count]) => (name === "at" ? [] : [`${name} ${count}`])).join(", ");

// What this run made is in the account of the e2e user, and nothing of it in another one. What the owner or another bot
// started meanwhile is counted apart, so that using anvil during the check does not make it fail.
async function listAsBefore(before) {
  const [threads, plans, runs, recipes, shown, others] = sql(
    // The bot of either owner: whatever the one that the owner still has would make counts against the run.
    `with checks as (select id from public.clients where name = :'bot'),
     made as (
       select t.id, t.owner_id, public.place(t) in ('current', 'snoozed', 'settled') as listed,
         coalesce(t.client_id in (select id from checks), false) or coalesce(run.client_id in (select id from checks), false)
           or t.rehearsed_recipient is not null as mine
       from public.threads t left join public.recipe_runs run on run.id = t.recipe_run_id
       where t.created_at > :'at'),
     counted (kind, owner_id) as (
       select 'thread', owner_id from made where mine
       union all select 'plan', p.owner_id from public.plans p join made on made.id = p.thread_id and made.mine
       union all select 'run', owner_id from public.recipe_runs where created_at > :'at' and client_id in (select id from checks)
       union all select 'recipe', r.owner_id from public.recipe_versions v join public.recipes r on r.id = v.recipe_id
         where v.created_at > :'at' and v.client_id in (select id from checks)),
     split as (
       select kind, concat_ws(' ', count(*) filter (where owner_id = ${E2E_ID}), count(*) filter (where owner_id <> ${E2E_ID})) as pair
       from counted group by kind)
     select coalesce((select pair from split where kind = 'thread'), '0 0'), coalesce((select pair from split where kind = 'plan'), '0 0'),
       coalesce((select pair from split where kind = 'run'), '0 0'), coalesce((select pair from split where kind = 'recipe'), '0 0'),
       (select count(*) from made where mine and listed and owner_id <> ${E2E_ID}),
       (select count(*) from made join public.people u on u.user_id = made.owner_id where not mine and listed and u.email not in ${TEST_PEOPLE});`,
    { bot: BOT, e2e: E2E, at: before.at },
  ).split("|");
  const [ofE2e, ofOthers] = [0, 1].map((side) => [threads, plans, runs, recipes].map((pair) => Number(pair.split(" ")[side])));
  const said = (/** @type {number[]} */ [thread, plan, run, recipe]) => `${thread} threads, ${plan} plans, ${run} recipe runs, ${recipe} saved recipe versions`;
  const after = ownersList();
  publish("The account of the owner before and after this run", [
    `The list before: ${inWords(before)}`,
    `The list after: ${inWords(after)}`,
    `This run made in the account of the e2e user: ${said(ofE2e)}`,
    `And in any other account: ${said(ofOthers)}`,
    `Threads that somebody else started meanwhile: ${others}`,
  ].join("\n"));
  // Some checks start no thread.
  expect((!runsAll || ofE2e[0] > 0) && ofOthers.every((count) => count === 0), "What Verify made is not all in the account of the e2e user");
  expect(shown === "0" && after.all === before.all + Number(others), "Running Verify changed the list of the owner");
}

// The migration settled what had ended. Until then the list had every thread.
function cleanup() {
  const [before, loose, settled, rehearsals, runs, kept] = sql(
    `with cleaned as (select min(settled_at) as at from public.threads where settled_because = 'cleanup'),
       old as (select t.*, public.place(t) as place from public.threads t join public.people u on u.user_id = t.owner_id, cleaned
         where u.email <> :'e2e' and t.created_at < cleaned.at)
     select count(*), count(*) filter (where project_id is null), count(*) filter (where place = 'settled'),
       count(*) filter (where place = 'rehearsal'), count(*) filter (where place = 'run'), count(*) filter (where place in ('current', 'snoozed')) from old;`,
    { e2e: E2E },
  ).split("|");
  publish("The threads of the owner from before the cleanup", [
    `In the list before it: ${before}, of them without a project: ${loose}`,
    `Where they are now: ${kept} on top, ${settled} settled, ${rehearsals} rehearsals, ${runs} of recipe runs. None was deleted`,
  ].join("\n"));
}

async function keptFile(id) {
  const line = `line ${randomBytes(8).toString("hex")}`;
  const prompt = `Do two things and change nothing else:
1. Run with Bash: ${TMP}
2. Write a report named verify-report.md that has only this line, and leave it where this thread keeps reports: ${line}
Then answer with what the first one printed and the path of the report.`;
  await call("reply", { thread_id: id, message: prompt });
  await finished(id, viaMcp);
  const { printed, machines } = recordOf(id);
  expect(ON_DISK.test(printed.join("\n")), `${id}: /tmp of a new machine is not on the disk: ${printed.join("\n")}`);
  // The kernel keeps a part of the 8192 MB for itself.
  const { machine } = await viaMcp(id);
  const memory = Number(/ of (\d+) MB of memory free/.exec(machine)?.[1]);
  expect(memory > 7_400 && memory <= 8_192, `${id}: a new ec2-small does not report about 8 GB of memory: ${machine}`);
  const { file: report, bytes } = await keptOf(id, "artifacts/verify-report.md");
  expect(bytes.toString().includes(line), `${id}: the kept report has other content`);
  expect(createHash("sha256").update(bytes).digest("hex") === report.sha256, `${id}: the kept report does not match its sha256`);
  publish("A new machine has 8 GB of memory and /tmp on the disk, and a thread of anvil kept a report", [
    `Thread ${id} on ${machines[0].id}: ${memory} MB of memory, ${/** @type {RegExpExecArray} */ (ON_DISK.exec(printed.join("\n")))[0]}`, `Kept: ${report.name}, ${report.size} bytes, sha256 ${report.sha256}`,
  ].join("\n"));
}

// Without the cache of turbo, because CI fills it from a clean copy and a thread would only replay that.
const CHECK = `Do three things and change no file of the repository:
1. Run with Bash: wc -c *lock*
2. Run the full check with exactly this command: TURBO_FORCE=true npm run check > $HOME/check.log 2>&1; echo "The check ended with $?"
3. While it runs, read packages/protocol/src/machines.ts and say which disk size each machine type has.
Then answer with the three results, and with the line of $HOME/check.log that says how many tasks turbo took from its cache.
If the check fails, repair nothing and answer with its error.`;

// A turn of a thread: how long it took, how long until the agent could begin, how many calls to the model it made, and what
// all calls of the thread say.
const paceOf = (id, since) =>
  JSON.parse(
    sql(
      `with turn as (
         select min(h.created_at) filter (where h.action = 'start') as began, min(h.created_at) filter (where h.action = 'finish') as ended
         from public.thread_history h where h.thread_id = :'id' and h.state_version > :'since'::int)
       select json_build_object(
         'active_s', round(extract(epoch from turn.ended - turn.began)::numeric, 1),
         'prepared_s', (select round(extract(epoch from min(c.ended_at - c.total_ms * interval '1 millisecond') - turn.began)::numeric, 1)
           from public.model_calls c where c.thread_id = t.id and c.state_version > :'since'::int and c.kind = 'call'),
         'calls', (select count(*) from public.model_calls c where c.thread_id = t.id and c.state_version > :'since'::int and c.kind = 'call'),
         'thread', public.thread_pace(t))
       from public.threads t, turn where t.id = :'id';`,
      { id, since },
    ),
  );

async function pace(id) {
  const since = versionOf(id);
  await call("reply", { thread_id: id, message: CHECK });
  const answer = await finished(id, viaMcp);
  const used = usedBy(id, since);
  const printed = recordOf(id, since).printed.join("\n");
  const slept = used.filter(({ tool, input }) => tool === "Bash" && /\bsleep\s+\d/.test(input));
  expect(!slept.length, `${id}: it waited with sleep: ${JSON.stringify(slept)}`);
  expect(!/EBUSY/.test(printed), `${id}: npm met EBUSY: ${printed}`);
  expect(!used.some(({ input }) => /\bnpm (ci|install)\b/.test(input)), `${id}: it installed the dependencies again`);
  const checks = used.filter(({ tool, input }) => tool === "mcp__anvil__start_process" && input.includes("npm run check"));
  expect(checks.length === 1 && checks[0].input.includes("TURBO_FORCE=true"), `${id}: the check did not run once in the background without the cache: ${JSON.stringify(used)}`);
  expect(/^The check ended with 0$/m.test(printed), `${id}: the full check failed in its workspace: ${answer}`);

  const measured = paceOf(id, since);
  expect(measured.calls > 0 && measured.thread?.calls >= measured.calls, `${id}: its calls to the model were not recorded: ${JSON.stringify(measured)}`);
  publish("A thread passed the full check in the background, without the cache, sleep, EBUSY or an install of its own", [
    `Thread ${id}`, `Lockfiles: ${printed.match(/^ *\d+ \S*lock\S*$/gm)?.map((line) => line.trim()).join(", ")}`, `Pace: ${JSON.stringify(measured)}`, `Tools: ${used.map(({ tool }) => tool).join(", ")}`, `Answer: ${answer}`,
  ].join("\n"));
}

// The real account is never filled: the machines function fails where AWS would, with the name AWS gives the error.
// Everything after that is real. The error is set with the thread, before anything can start it. Then the same machine is
// broken in each way.
async function withoutAgent() {
  const waits = isChosen("no-room");
  const title = "Rehearsal: AWS has no room, and then the machine breaks, without an agent";
  const id = sql(
    `begin;
select id from public.create_thread(p_prompt => 'Run the commands of each check.', p_profile => 'code', p_title => :'title', p_client_id => (
    select id from public.clients where name = :'bot' and owner_id = ${E2E_ID})) \\gset
update public.threads set rehearsed_aws_error = nullif(:'error', ''), workflow = :'workflow'::jsonb where id = :'id';
select :'id';
commit;`,
    { title, bot: BOT, e2e: E2E, error: waits ? "InsufficientInstanceCapacity" : "", workflow: JSON.stringify(withCommands("started.txt", "echo started > started.txt")) },
  );
  await watch(title, id, async () => {
    if (!waits) await finished(id, viaMcp);
    await oneAfterAnother(id, WITHOUT_AGENT);
  });
}

async function noRoom(id) {
  await fullAccount(id);
  await startedByItself(id);
}

async function fullAccount(id) {
  const setError = (error) => sql("update public.threads set rehearsed_aws_error = nullif(:'error', '') where id = :'id';", { id, error });
  const refusals = new Set();
  // Four tries, because three failed starts end a thread.
  async function refused(times, error) {
    const started = Date.now();
    while (refusals.size < times) {
      const at = sql("select retry_at from public.thread_runs where thread_id = :'id' and no_room like '%(' || :'error' || ')';", { id, error });
      if (at) refusals.add(at);
      expect(Date.now() - started < PATIENCE_MS, `${id}: AWS refused it only ${refusals.size} times`);
      await pause(LOOK_MS);
    }
    const { state, machine } = await viaMcp(id);
    expect(state === "queued", `${id}: it did not wait, it is ${state}`);
    expect(machine?.includes("Waiting for room in AWS since") && machine.includes(error), `${id}: status does not say why it waits: ${machine}`);
    return machine;
  }
  try {
    const capacity = await refused(2, "InsufficientInstanceCapacity");
    setError("VcpuLimitExceeded");
    const quota = await refused(4, "VcpuLimitExceeded");
    const counted = sql("select attempts from public.thread_runs where thread_id = :'id';", { id });
    expect(Number(counted) <= 1, `${id}: waiting counted as ${counted} failed starts`);
    expect(!recordOf(id).machines.length, `${id}: a machine started without room`);
    publish("A thread waited while AWS had no room (the refusals were rehearsed, not real)", [
      `Thread ${id}: refused ${refusals.size} times`, `First: ${capacity}`, `Then: ${quota}`,
    ].join("\n"));
  } finally {
    setError("");
  }
}

async function startedByItself(id) {
  await finished(id, viaMcp);
  const { actions } = recordOf(id);
  expect(actions === "create start finish", `${id}: it did not start by itself: ${actions}`);
  expect((await keptOf(id, "started.txt")).bytes.toString() === "started\n", `${id}: its command did not run`);
  expect(!(await viaMcp(id)).machine?.includes("Waiting for room"), `${id}: status still says that it waits`);
  publish("The thread that waited for room started by itself", `Thread ${id}: ${actions}`);
}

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
Two more messages arrive before you are done. Do what each one asks as soon as you read it, then finish the list. Then answer with everything that echo printed.`;

// The machine has to be gone, so that the thread waits for it long enough to get a message meanwhile.
async function midTurn(id) {
  await machineIs(id, "destroyed");
  const since = versionOf(id);
  const turn = since + 2;
  await ask(id, BUSY);
  const early = extraCommand();
  const first = await call("reply", { thread_id: id, message: early.message });
  expect(first.state === "queued" && first.message_state === "waiting", `${id}: a queued thread answered ${JSON.stringify(first)}`);
  expect((await undelivered(id)).includes(first.message_id), `${id}: status does not show the waiting message`);

  await printedBy(id, /started [0-9a-f]{16}/, since);
  await refusedWhileItWorks(id);
  const late = extraCommand();
  const sent = { thread_id: id, message: late.message, idempotency_key: randomUUID() };
  const second = await call("reply", sent);
  expect(second.state === "running" && second.state_version === turn, `${id}: the reply changed the turn: ${JSON.stringify(second)}`);
  const listed = await undelivered(id);
  expect(second.message_state === "delivered" || listed.includes(second.message_id) || deliveryOf(second.message_id).at, `${id}: status hides a waiting message`);
  const again = await call("reply", sent);
  expect(again.message_id === second.message_id, `${id}: the same idempotency_key stored a second message`);

  await printedBy(id, new RegExp(late.result), since);
  const during = await viaMcp(id);
  expect(during.state === "running" && during.state_version === turn, `${id}: its turn had ended when the message was done: ${during.state}`);
  const answer = await finished(id, viaMcp);
  const { actions, printed } = recordOf(id, since);
  expect(actions === "reply start finish", `${id}: the messages did not stay in one turn: ${actions}`);
  for (const [{ message_id: message }, { result }] of [[first, early], [second, late]]) {
    const { version, times } = deliveryOf(message);
    expect(version === turn && times === 1, `${id}: ${message} was delivered ${times} times, in turn ${version}`);
    expect(printed.filter((text) => text.includes(result)).length === 1, `${id}: ${result} was not printed exactly once`);
    expect(answer.includes(result), `${id}: the answer lacks ${result}: ${answer}`);
  }
  expect(!(await undelivered(id)).length, `${id}: status still shows undelivered messages`);
  publish("A message sent while the thread ran was read and done in that same turn", [
    `Thread ${id}: ${actions}`, `Sent while queued: ${first.message_state}, then done: ${early.result}`,
    `Sent while running: ${second.message_state}, delivered at ${deliveryOf(second.message_id).at}, then done: ${late.result}`, `Answer: ${answer}`,
  ].join("\n"));
}

// Its last step is a command, so no agent is left to read what arrives then. All rehearsals share this process, which once
// stood still for over two minutes, so the step lasts longer than that.
const ALONE = { runsOn: "ec2-small", setup: [], desktop: false, steps: [{ agent: "" }], artifacts: [] };
const TAIL = { ...ALONE, steps: [...ALONE.steps, { run: "sleep 300" }] };

async function afterTurn(id) {
  const setWorkflow = (workflow) =>
    sql("update public.threads set workflow = :'workflow'::jsonb where id = :'id';", { id, workflow: JSON.stringify(workflow) });
  const since = versionOf(id);
  setWorkflow(TAIL);
  await ask(id, READY);
  for (const started = Date.now(); ; await pause(2_000)) {
    // The answer is stored while the agent still writes it, and until the agent ends it would read a message. So without
    // the number of the step, the answer has to be some seconds old.
    const { state, step, answered } = JSON.parse(
      sql(
        `select json_build_object('state', state, 'step', workflow_step, 'answered', exists (
           select 1 from public.thread_parts p
           where p.thread_id = t.id and p.state_version = t.state_version and p.part ->> 'type' = 'text'
             and p.created_at < clock_timestamp() - interval '10 seconds'))
         from public.threads t where id = :'id';`,
        { id },
      ),
    );
    if (state === "running" && (step === 1 || answered)) break;
    expect(!FINAL.includes(state), `${id}: it ended before the message was sent: state ${state}, workflow_step ${step}`);
    expect(Date.now() - started < PATIENCE_MS, `${id}: its last step was not seen in time: state ${state}, workflow_step ${step}`);
  }
  const { message, result } = extraCommand();
  const sent = await call("reply", { thread_id: id, message });
  expect(sent.state === "running" && sent.message_state === "waiting", `${id}: the message did not wait for the turn to end: ${JSON.stringify(sent)}`);
  // The turn at work already has its steps. The next one has nothing to wait for.
  setWorkflow(ALONE);
  const answer = await finished(id, viaMcp);
  const { actions } = recordOf(id, since);
  const { version, times } = deliveryOf(sent.message_id);
  expect(actions === "reply start finish reply start finish", `${id}: the message did not start one more turn: ${actions}`);
  expect(version === since + 5 && times === 1, `${id}: the message was delivered ${times} times, in turn ${version}`);
  expect(answer.includes(result), `${id}: the answer lacks ${result}: ${answer}`);
  publish("A message that came too late for its turn started the next one by itself", [`Thread ${id}: ${actions}`, `Answer: ${answer}`].join("\n"));
}

const SITE = `import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
const run = "run-" + randomUUID();
const pages = {
  "/": "<title>First</title><h1>First page</h1><a href='/second'>Second page</a>",
  "/second": "<title>Second</title><h1>Second page</h1><p>" + run + "</p>",
};
createServer(({ url }, response) => {
  console.log("asked for " + url);
  response.setHeader("Content-Type", "text/html");
  response.end(url === "/run" ? run : (pages[url] ?? ""));
}).listen(4173, "127.0.0.1", () => console.log("ready on 4173"));`;
const SERVE = `Write this file as server.mjs in your workspace, without changes:
${SITE}

It is a dev server that names itself anew every time it starts. Do these in order, each in a call of its own:
1. Start it with node server.mjs and leave it running.
2. With Bash, run: echo "first $(curl -s http://localhost:4173/run)"
3. Open http://localhost:4173 in the browser of this machine, click the link "Second page", and take the screenshot dev-server.png.
4. Keep dev-server.png as an artifact of this thread.
5. Read the output of the server.
Leave the server running and answer with its name.`;
const STILL = `Do not start or stop anything. With Bash, run: echo "second $(curl -s http://localhost:4173/run)"
Answer with what it printed.`;
const AGAIN = `Some time has passed. Look with list_processes at whether the server you started still runs. If it does not, start it again.
Then run with Bash: echo "third $(curl -s http://localhost:4173/run)"
Then stop the server, and run with Bash: echo "stopped $(curl -s -o /dev/null -w '%{http_code}' http://localhost:4173/run)"
Answer with what both printed.`;

// The tools that worked since a version of the thread, in order.
const usedBy = (id, since) =>
  JSON.parse(
    sql(
      `select coalesce(json_agg(json_build_object('tool', part ->> 'toolName', 'input', part ->> 'input') order by state_version, seq), '[]')
       from public.thread_parts where thread_id = :'id' and state_version > :'since'::int and part ->> 'state' = 'output-available';`,
      { id, since },
    ),
  );

// The name that the server had when a command asked for it.
const serverNamed = (id, word) => new RegExp(`^${word} (run-[0-9a-f-]{36})`, "m").exec(recordOf(id).printed.join("\n"))?.[1];

async function devServer(id) {
  const since = versionOf(id);
  const printed = () => recordOf(id, since).printed.join("\n");
  await ask(id, SERVE);
  await finished(id, viaMcp);
  const first = serverNamed(id, "first");
  expect(first, `${id}: a later command did not reach the server: ${printed()}`);
  const used = usedBy(id, since);
  const started = used.findIndex(({ tool }) => tool === "mcp__anvil__start_process");
  const opened = used.findIndex(({ tool, input }) => tool === "Bash" && /\bbrowse\b.*localhost:4173/.test(input));
  expect(started >= 0 && opened > started, `${id}: the browser did not open the server in a later command: ${JSON.stringify(used)}`);
  const { file: picture, bytes } = await keptOf(id, "dev-server.png");
  expect(bytes.subarray(1, 4).toString() === "PNG", `${id}: dev-server.png is not a picture`);
  mkdirSync(PICTURES, { recursive: true });
  writeFileSync(`${PICTURES}/dev-server.png`, bytes);

  await ask(id, STILL);
  await finished(id, viaMcp);
  const second = serverNamed(id, "second");
  expect(second === first, `${id}: the follow-up found ${second} and not ${first}: ${printed()}`);
  const { machines } = recordOf(id);
  expect(machines.length === 1, `${id}: it used ${machines.length} machines`);

  publish("A dev server outlived its command and its turn, and was opened in Chromium without Docker", [
    `Thread ${id} on ${machines[0].id}`,
    `First turn: ${first}`,
    `Follow-up: ${second}`,
    `Screenshot: ${PICTURES}/${picture.name}, ${picture.size} bytes, sha256 ${picture.sha256}`,
  ].join("\n"));
}

// After the idle machine was deleted with the server running, which the check of messages before this one waits for.
async function serverAfterStop(id) {
  if (!isChosen("messages")) await machineIs(id, "destroyed");
  const since = versionOf(id);
  const first = serverNamed(id, "first");
  await ask(id, AGAIN);
  await finished(id, viaMcp);
  const printed = () => recordOf(id, since).printed.join("\n");
  const third = serverNamed(id, "third");
  expect(first && third && third !== first, `${id}: the server was not started again: ${printed()}`);
  expect(/^stopped 000/m.test(printed()), `${id}: the server did not stop: ${printed()}`);
  publish("A dev server that ended with its machine was started again", [
    `Thread ${id}, first: ${first}`,
    `The idle machine was deleted with the server running. On the next one: ${third}`,
    "Stopped by the agent: the port no longer answers",
  ].join("\n"));
}

// Another Claude account, with a token that Claude does not know. The secret, the access of the machine to it and what
// Claude Code says are real, and the thread has to name the account.
async function refusedAccount(id) {
  const name = "Rehearsal";
  const accounts = async () => (await call("list_claude_accounts", {})).claude_accounts;
  const remove = () => call("remove_claude_account", { claude_account: name });
  const listed = await accounts();
  const standard = listed.find(({ is_default }) => is_default).claude_account;
  if (listed.some(({ claude_account }) => claude_account === name)) await remove();
  await call("add_claude_account", { name, token: `sk-ant-oat01-${randomBytes(48).toString("hex")}` });
  try {
    await ask(id, READY, { claude_account: name });
    const refusal = await finished(id, viaMcp).then(() => "It ended without a failure", ({ message: said }) => said);
    expect(refusal.includes(`Claude account "${name}"`), `${id}: the failure does not name the account: ${refusal}`);
    const { state } = (await accounts()).find(({ claude_account }) => claude_account === name);
    expect(state === "session_failed", `${id}: the account shows as ${state}`);
    await ask(id, READY, { claude_account: standard });
    const answer = await finished(id, viaMcp);
    publish("A Claude account with a refused token was named, and its thread went on with another account", `${refusal}\nThen: ${answer}`);
  } finally {
    await remove();
  }
}

const PLANNED = `Write the file planned.txt with the word planned in your workspace, and print it with cat.
Your proposal has one entry in details, with a Mermaid flowchart of the two steps.`;

// Each message names its model and effort, because the work of the plan left the thread on Opus in low.
const ask = (id, message, more = {}) => call("reply", { thread_id: id, message, model: "sonnet", effort: "medium", ...more });

// Of the first turn, which has the model that the thread was created with.
async function askedForSonnet(id) {
  const [first] = modelsOf(id).split(", ");
  expect(first === "1 claude-sonnet-5-6 medium", `${id}: a thread that asked for Sonnet used ${first || "nothing"}`);
  publish("A thread used the model it was created with", `Thread ${id}: ${first}`);
}

// The same decision as the button of the page Plans, in the name of the e2e user, whose bot asked for the plan. It
// chooses another model than the thread has, and less effort: with the same model, a lost choice would not show.
const approve = (id) =>
  sql(
    `select public.decide_plan(null, null, t.id, t.latest_plan_version, t.latest_plan_sha256, 'approved', null, null, null, 'opus', 'low', false)
     from public.threads t where t.id = :'id';`,
    { id },
  );

async function planFirst(id) {
  for (const started = Date.now(); stateOf(id) !== "waiting"; await pause(LOOK_MS)) {
    const { state, failure } = viaDatabase(id);
    expect(!FINAL.includes(state), `${id} ended as ${state} without a plan: ${failure}`);
    expect(Date.now() - started < PATIENCE_MS, `${id}: it handed in no plan`);
  }
  const { html, plan_version: version } = await call("plan", { thread_id: id });
  const early = recordOf(id).printed.some((text) => text.trim() === "planned");
  // Before anything is said about the plan, because the other checks of this thread need it to go on.
  approve(id);
  const answer = await finished(id, viaMcp);
  expect(html.includes("```mermaid"), `${id}: the plan has no diagram in its details`);
  expect(!early, `${id}: it worked before the approval`);
  const { actions, printed } = recordOf(id);
  expect(actions === "create start propose approve start finish", `${id}: it did not plan once and then work: ${actions}`);
  expect(printed.some((text) => text.trim() === "planned"), `${id}: it did not do the work: ${printed.join("\n")}`);
  const used = expectUsed(id, "1 claude-sonnet-5-6 medium, 2 claude-opus-5-6 low");
  publish("A bot asked for a plan first, and the work started after its approval, with the model and effort chosen for it", [`Thread ${id}, plan version ${version}: ${actions}`, used, `Answer: ${answer}`].join("\n"));
}

// What each shared thread checks, in this order.
const OF_BOT = [["hot-follow-up", hotFollowUp], ["kept-file", keptFile], ["full-check", pace], ["settling", settling]];
// The one that turns the machine off comes last.
const WITHOUT_AGENT = [["no-room", noRoom], ["killed-worker", lostWorker], ["full-memory", outOfMemory], ["machine-off", lostMachine]];
// Everything that needs an agent and neither a project nor a machine of its own. A plan has to be asked for with the
// thread, so it comes first, and what breaks the machine comes last.
const WITH_AGENT = [
  ["plan-first", planFirst],
  ["sonnet", askedForSonnet],
  ["dev-server", devServer],
  ["messages", midTurn],
  ["dev-server", serverAfterStop],
  ["refused-account", refusedAccount],
  ["late-message", afterTurn],
  ["kept-conversation", keptConversation],
];

const withAgent = () => {
  const plans = isChosen("plan-first");
  return rehearse("Rehearsal: every check that shares an agent, a plan before the work first", plans ? PLANNED : READY, async (id) => {
    if (!plans) await finished(id, viaMcp);
    await oneAfterAnother(id, WITH_AGENT);
  }, { plan_first: plans });
};

// Starts what these checks need, unless none of them was asked for. A failure that is not of one of them alone is of all.
async function part(checks, work) {
  const names = [...new Set(checks)].filter(isChosen);
  if (!names.length) return;
  try {
    for (const message of (await work()) ?? []) failures.push({ names, message });
  } catch (/** @type {any} */ { message }) {
    failures.push({ names, message });
  }
}
const namesOf = (checks) => checks.map(([name]) => name);

const before = ownersList();
issue();
try {
  cleanup();
  const { repositories } = await call("list_available_repos", {});
  console.log(`The GitHub App can see ${repositories.length} repositories`);
  // The e2e user can use no other repository.
  await call("register_project", { repository: REPOSITORY });
  const after = (await call("list_available_repos", {})).repositories;
  console.log(`${after.filter(({ project }) => project).length} of them are projects`);
  console.log(`::notice::New machines before this run: work started after ${newMachines()} s, the median of the last 3`);
  await Promise.all([
    part(namesOf(OF_BOT), bot),
    part(["composer"], composer),
    part(namesOf(WITHOUT_AGENT), withoutAgent),
    part(namesOf(WITH_AGENT), withAgent),
    part(["models"], () => checkModels({ rehearse, finished, look: viaMcp })),
    part(["recipes"], checkRecipes),
    part(["earlier-saves"], saveEarlier),
  ]);
  await part(["marks"], marks);
  await part(CHECKS.verify, () => listAsBefore(before));
  console.log(`::notice::New machines now: work started after ${newMachines()} s, the median of the last 3`);
  for (const { names, message } of failures) {
    markFailed(...names);
    console.log(`::error::${names.join(", ")}: ${message.replaceAll("\n", " | ")}`);
    process.exitCode = 1;
  }
} finally {
  revoke();
}
