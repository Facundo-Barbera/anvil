import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { createClient } from "@supabase/supabase-js";
import { createThreadCore } from "./core.ts";

const POSTGRES = "public.ecr.aws/supabase/postgres:17.11.0.006";
const POSTGREST = "public.ecr.aws/supabase/postgrest:v16.5";
const MIGRATION = new URL("../../supabase/migrations/20261229000300_thread_core.sql", import.meta.url);

const name = `anvil-threads-e2e-${randomBytes(4).toString("hex")}`;
const password = randomBytes(16).toString("hex");
const jwtSecret = randomBytes(32).toString("hex");
const docker = (args, input) =>
  execFileSync("docker", args, { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
const psql = (sql, user = "postgres") =>
  docker(
    ["exec", "-i", "-e", `PGPASSWORD=${password}`, `${name}-db`, "psql", "-h", "127.0.0.1",
      "-U", user, "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-qAt"],
    sql,
  ).trim();

function cleanup() {
  spawnSync("docker", ["rm", "-fv", `${name}-api`, `${name}-db`], { stdio: "ignore" });
  spawnSync("docker", ["network", "rm", name], { stdio: "ignore" });
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    cleanup();
    process.exit(1);
  });
}

async function until(label, check) {
  let last;
  for (let i = 0; i < 90; i++) {
    try {
      if (await check()) return;
    } catch (error) {
      last = error;
    }
    await sleep(500);
  }
  throw new Error(`${label} did not become ready`, { cause: last });
}

function token(role) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ role })}`;
  return `${body}.${createHmac("sha256", jwtSecret).update(body).digest("base64url")}`;
}

async function boot() {
  docker(["network", "create", name]);
  docker(["run", "-d", "--name", `${name}-db`, "--network", name,
    "--tmpfs", "/var/lib/postgresql/data", "-e", `POSTGRES_PASSWORD=${password}`, POSTGRES]);
  await until("Postgres", () => psql("select 1 from pg_roles where rolname = 'authenticator'") === "1");
  psql(readFileSync(MIGRATION, "utf8"));
  psql(`alter role authenticator with login password '${password}'`, "supabase_admin");

  docker(["run", "-d", "--name", `${name}-api`, "--network", name, "-p", "127.0.0.1::3000",
    "-e", `PGRST_DB_URI=postgres://authenticator:${password}@${name}-db:5432/postgres`,
    "-e", "PGRST_DB_SCHEMAS=public", "-e", "PGRST_DB_ANON_ROLE=anon",
    "-e", `PGRST_JWT_SECRET=${jwtSecret}`, POSTGREST]);
  const url = `http://${docker(["port", `${name}-api`, "3000"]).trim().split("\n")[0]}`;
  await until("PostgREST", async () => (await fetch(url)).status < 500);

  return (role) =>
    createClient(url, token(role), {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: (input, init) => fetch(String(input).replace("/rest/v1", ""), init) },
    });
}

const system = { kind: "system" };
const owner = { kind: "owner" };
const bot = { kind: "bot", id: randomUUID() };
const stranger = { kind: "bot", id: randomUUID() };
const plan = { plan_version: 1, plan_sha256: "a".repeat(64) };
const moves = {
  start: { action: "start" },
  ask: { action: "ask", question: "Which one?" },
  propose: { action: "propose", ...plan },
  finish: { action: "finish", response: "An answer" },
  fail: { action: "fail", failure: { code: "time_limit", message: "Ran too long" } },
  reply: { action: "reply", message: "Go on" },
  approve: { action: "approve", ...plan },
  request_changes: { action: "request_changes", ...plan, comments: [] },
  cancel: { action: "cancel" },
};
const actorFor = (action) =>
  ["start", "ask", "propose", "finish", "fail"].includes(action) ? system : owner;

async function run(clientFor) {
  const admin = clientFor("service_role");
  const core = createThreadCore(admin);
  const refused = (promise, code) =>
    assert.rejects(promise, (error) => {
      assert.equal(error.code, code, String(error.cause?.message ?? error));
      return true;
    });
  const move = (thread, action) => core.transition(thread.id, moves[action], actorFor(action));
  const reach = async (...actions) => {
    let thread = await core.create({ prompt: "Compare three libraries", profile: "code" }, owner);
    for (const action of actions) thread = await move(thread, action);
    return thread;
  };
  const passed = (label) => console.log(`ok  ${label}`);

  const plain = await reach("start", "finish");
  assert.equal(plain.state, "done");
  assert.equal(plain.access, "none");
  assert.equal(plain.project_id, null);
  assert.equal(plain.repository, null);
  assert.equal(plain.delivery, null);
  assert.equal(plain.response, "An answer");
  assert.deepEqual(plain.outputs, {});
  assert.deepEqual((await core.history(plain.id, owner)).map((row) => row.to_state), ["queued", "running", "done"]);
  assert.deepEqual((await core.events(plain.id, owner)).map((row) => row.type),
    ["thread.queued", "thread.running", "thread.done"]);
  passed("a thread with no repository and no outputs reaches done");

  const routes = {
    queued: { path: [], legal: { start: "running", cancel: "canceled" } },
    running: {
      path: ["start"],
      legal: { ask: "waiting", propose: "waiting", finish: "done", fail: "failed", cancel: "canceled" },
    },
    "waiting for reply": { path: ["start", "ask"], legal: { reply: "queued", cancel: "canceled" } },
    "waiting for approval": {
      path: ["start", "propose"],
      legal: { approve: "queued", request_changes: "queued", cancel: "canceled" },
    },
    done: { path: ["start", "finish"], legal: { reply: "queued" } },
    failed: { path: ["start", "fail"], legal: { reply: "queued" } },
    canceled: { path: ["cancel"], legal: {} },
  };
  await Promise.all(Object.entries(routes).map(async ([from, { path, legal }]) => {
    const fixed = await reach(...path);
    for (const action of Object.keys(moves)) {
      if (legal[action]) {
        const moved = await move(await reach(...path), action);
        assert.equal(moved.state, legal[action], `${from} ${action}`);
        assert.equal(moved.state_version, fixed.state_version + 1);
      } else {
        const code = from === "waiting for approval" && action === "reply" ? "approval_pending" : "invalid_state";
        await refused(move(fixed, action), code);
      }
    }
    assert.deepEqual(await core.get(fixed.id, owner), fixed);
    assert.equal((await core.history(fixed.id, owner)).length, fixed.state_version);
    assert.equal((await core.events(fixed.id, owner)).length, fixed.state_version);
  }));
  passed("every state and action pair is allowed or rejected as planned, and rejections write nothing");

  const rich = await reach("start");
  const outputs = { commit: "abc", nested: { list: [1, null, true] } };
  const finished = await core.transition(rich.id, { action: "finish", response: "Done", outputs }, system);
  assert.deepEqual(finished.outputs, outputs);
  const continued = await move(finished, "reply");
  assert.equal(continued.response, null);
  assert.deepEqual(continued.outputs, {});
  assert.deepEqual((await core.history(rich.id, owner))[2].detail, { response: "Done", outputs });
  passed("outputs are stored untouched and stay in history after a reply");

  const delivery = { branch: "fix/export", pullRequest: { draft: true } };
  const requested = await core.create(
    { prompt: "Fix this", profile: "code", repository: "owner/name", access: "write", delivery }, owner,
  );
  assert.equal(requested.repository, "owner/name");
  assert.deepEqual(requested.delivery, delivery);
  const started = await core.transition(requested.id, { action: "start", delivery: {} }, system);
  assert.deepEqual(started.delivery, delivery);
  await refused(core.create({ prompt: "x", profile: "code", delivery: [] }, owner), "invalid_input");
  passed("only the requester sets the delivery, and there is none by default");

  const running = await reach("start");
  await refused(core.transition(running.id, { action: "finish", response: " " }, system), "invalid_input");
  await refused(core.transition(running.id, { action: "finish" }, system), "invalid_input");
  await refused(core.transition(running.id, { action: "finish", response: "x", outputs: [] }, system), "invalid_input");
  await refused(core.transition(running.id, { action: "fail", failure: {} }, system), "invalid_input");
  await refused(core.transition(running.id, { action: "propose" }, system), "invalid_input");
  await refused(core.transition(running.id, { action: "ask" }, system), "invalid_input");
  await refused(core.transition(running.id, moves.finish, owner), "actor_not_allowed");
  await refused(core.transition(running.id, moves.finish, system, 1), "version_conflict");
  await refused(core.create({ prompt: " ", profile: "code" }, owner), "invalid_input");
  passed("bad input, wrong actors and stale workers are rejected");

  const owned = await core.create({ prompt: "Mine", profile: "code" }, bot);
  await refused(core.get(owned.id, stranger), "not_found");
  await refused(core.history(owned.id, stranger), "not_found");
  await refused(core.transition(owned.id, moves.cancel, stranger), "not_found");
  assert.deepEqual((await core.listOpen(bot)).map((thread) => thread.id), [owned.id]);
  assert.deepEqual(await core.listOpen(stranger), []);
  await move(owned, "start");
  await move(owned, "propose");
  await refused(core.transition(owned.id, moves.approve, bot), "not_delegated");
  await refused(core.transition(owned.id, { ...moves.approve, plan_version: 2 }, owner), "stale_plan");
  await refused(core.transition(owned.id, { ...moves.approve, plan_sha256: "b".repeat(64) }, owner), "stale_plan");
  const approved = await core.transition(owned.id, { ...moves.approve, delegation_id: randomUUID() }, bot);
  assert.equal(approved.approved_plan_version, 1);
  assert.equal(approved.approved_plan_sha256, plan.plan_sha256);
  await move(owned, "start");
  await refused(move(owned, "propose"), "invalid_input");
  const revised = await core.transition(
    owned.id, { action: "propose", plan_version: 2, plan_sha256: "c".repeat(64) }, system,
  );
  assert.equal(revised.latest_plan_version, 2);
  assert.equal(revised.approved_plan_version, 1);
  passed("bots see only their threads and approvals name one exact plan");

  const input = { prompt: "Once", profile: "code", idempotency_key: "key-1" };
  const copies = await Promise.all(Array.from({ length: 8 }, () => core.create(input, bot)));
  assert.equal(new Set(copies.map((thread) => thread.id)).size, 1);
  assert.equal((await core.history(copies[0].id, bot)).length, 1);
  await refused(core.create({ ...input, prompt: "Twice" }, bot), "idempotency_conflict");
  assert.notEqual((await core.create(input, owner)).id, copies[0].id);
  const race = await reach("start");
  const results = await Promise.allSettled([move(race, "finish"), move(race, "cancel"), move(race, "fail")]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal((await core.history(race.id, owner)).length, 3);
  passed("concurrent creates and moves settle once");

  const target = await reach();
  psql(`create function public.e2e_refuse() returns trigger language plpgsql as
    $$ begin raise exception 'refused'; end $$;
    create trigger e2e_refuse before insert on public.thread_events
    for each row execute function public.e2e_refuse();`);
  await refused(move(target, "start"), "internal");
  psql("drop trigger e2e_refuse on public.thread_events; drop function public.e2e_refuse();");
  assert.deepEqual(await core.get(target.id, owner), target);
  assert.equal((await core.history(target.id, owner)).length, 1);
  passed("when the event cannot be written, the state and history roll back");

  const writes = [
    admin.from("threads").update({ state: "done" }).eq("id", target.id),
    admin.from("thread_history").delete().eq("thread_id", target.id),
    admin.from("thread_events").delete().eq("thread_id", target.id),
  ];
  for (const role of ["anon", "authenticated"]) {
    const client = clientFor(role);
    for (const table of ["threads", "thread_history", "thread_events"]) writes.push(client.from(table).select("*"));
    writes.push(client.rpc("create_thread", { p_prompt: "x", p_profile: "code" }));
    writes.push(client.rpc("transition_thread", { p_thread_id: target.id, p_action: "cancel", p_actor_kind: "owner" }));
  }
  for (const { error } of await Promise.all(writes)) assert.equal(error?.code, "42501");
  passed("no role can skip the core, and anon and authenticated see nothing");
}

try {
  await run(await boot());
} finally {
  cleanup();
}
