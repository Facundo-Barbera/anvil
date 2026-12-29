import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { registerHooks } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { setDefaultCACertificates } from "node:tls";
import { promisify } from "node:util";
import type { ThreadChange, ThreadStatus } from "../../contracts/pr6";

registerHooks({
  resolve: (specifier, context, next) =>
    next(/^(\.\.?\/)+[\w/-]+$/.test(specifier) && !context.parentURL?.includes("node_modules") ? `${specifier}.ts` : specifier, context),
});

const run = promisify(execFile);
const name = `anvil-webhooks-e2e-${randomBytes(4).toString("hex")}`;
const directory = mkdtempSync(join(tmpdir(), `${name}-`));
const postgresPassword = randomBytes(16).toString("hex");
const jwtSecret = randomBytes(32).toString("hex");
const migration = join(import.meta.dirname, "../../../supabase/migrations/20261229000600_webhooks.sql");

type Received = { path: string; headers: Record<string, string | string[] | undefined>; raw: string };
const botA = randomUUID();
const botB = randomUUID();
const received: Received[] = [];
const threads = new Map<string, ThreadStatus & { owner: string }>();
let answer = 200;

function jwt(role: string) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const content = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ role, exp: Math.floor(Date.now() / 1000) + 3600 })}`;
  return `${content}.${createHmac("sha256", jwtSecret).update(content).digest("base64url")}`;
}

async function sql(text: string, user = "postgres") {
  const { stdout } = await run("docker", [
    "exec", "-e", `PGPASSWORD=${postgresPassword}`, `${name}-db`,
    "psql", "-h", "127.0.0.1", "-U", user, "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-qAt", "-c", text,
  ]);
  return stdout.trim();
}

async function until(label: string, probe: () => Promise<boolean>) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (await probe().catch(() => false)) return;
    await sleep(300);
  }
  throw new Error(`${label} did not become ready`);
}

const databaseProxy = createHttpServer(async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  const headers = new Headers();
  for (const [key, value] of Object.entries(request.headers)) {
    if (value && !["host", "connection", "content-length", "transfer-encoding"].includes(key)) headers.set(key, String(value));
  }
  const upstream = await fetch(`${postgrestUrl}${request.url?.replace("/rest/v1", "")}`, {
    method: request.method,
    headers,
    body: chunks.length ? Buffer.concat(chunks) : undefined,
  });
  response.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") ?? "application/json" });
  response.end(Buffer.from(await upstream.arrayBuffer()));
});
let postgrestUrl = "";

class SimulatedBot {
  handled = new Map<string, number>();
  statusCalls = 0;
  actions: string[] = [];
  readonly id: string;

  constructor(id: string) {
    this.id = id;
  }

  wake(raw: string) {
    const threadId = JSON.parse(raw).thread.id as string;
    this.statusCalls += 1;
    const status = threads.get(threadId);
    if (!status || status.owner !== this.id) return;
    if (status.state_version <= (this.handled.get(threadId) ?? 0)) return;
    this.actions.push(`${threadId}@${status.state_version}:${status.next_action?.tool}`);
    this.handled.set(threadId, status.state_version);
  }
}

function cleanup() {
  try {
    execFileSync("docker", ["rm", "-fv", `${name}-rest`, `${name}-db`], { stdio: "ignore" });
  } catch {}
  try {
    execFileSync("docker", ["network", "rm", name], { stdio: "ignore" });
  } catch {}
  rmSync(directory, { recursive: true, force: true });
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.once(signal, () => {
    cleanup();
    process.exit(1);
  });
}

async function startDatabase() {
  await run("docker", ["network", "create", name]);
  await run("docker", [
    "run", "-d", "--name", `${name}-db`, "--network", name, "--memory", "1g",
    "--tmpfs", "/var/lib/postgresql/data:size=512m",
    "-e", `POSTGRES_PASSWORD=${postgresPassword}`, "public.ecr.aws/supabase/postgres:17.11.0.006",
  ]);
  await until("Postgres", async () => (await sql("select 1 from pg_roles where rolname = 'service_role'")) === "1");
  console.log(`Postgres ready after ${Math.round(performance.now() / 1000)} s`);
  await sql(`alter role authenticator with login password '${postgresPassword}'`, "supabase_admin");
  await sql(readFileSync(migration, "utf8"));
  await run("docker", [
    "run", "-d", "--name", `${name}-rest`, "--network", name, "--memory", "256m", "-p", "127.0.0.1::3000",
    "-e", `PGRST_DB_URI=postgres://authenticator:${postgresPassword}@${name}-db:5432/postgres`,
    "-e", "PGRST_DB_SCHEMAS=public", "-e", "PGRST_DB_ANON_ROLE=anon", "-e", `PGRST_JWT_SECRET=${jwtSecret}`,
    "public.ecr.aws/supabase/postgrest:v16.5",
  ]);
  const { stdout } = await run("docker", ["port", `${name}-rest`, "3000/tcp"]);
  postgrestUrl = `http://${stdout.trim().split("\n")[0]}`;
  await until("PostgREST", async () => (await fetch(`${postgrestUrl}/webhook_outbox`, {
    headers: { authorization: `Bearer ${jwt("service_role")}` },
  })).ok);
}

async function startBotServer() {
  const keyPath = join(directory, "key.pem");
  const certPath = join(directory, "cert.pem");
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1",
    "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost", "-keyout", keyPath, "-out", certPath,
  ], { stdio: "ignore" });
  const cert = readFileSync(certPath, "utf8");
  setDefaultCACertificates([cert]);
  const server = createHttpsServer({ key: readFileSync(keyPath), cert }, async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    received.push({ path: request.url ?? "", headers: request.headers, raw });
    response.writeHead(answer, answer === 302 ? { location: "/followed" } : {}).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
  return server;
}

async function scenarios(botHost: string, databaseUrl: string) {
  process.env.NEXT_PUBLIC_SUPABASE_URL = databaseUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = jwt("anon");
  process.env.SUPABASE_SECRET_KEY = jwt("service_role");
  process.env.ANVIL_WEBHOOK_HOSTS = botHost;
  process.env.ANVIL_WEBHOOK_SEALING_KEY = randomBytes(32).toString("base64");
  process.env.ANVIL_SWEEPER_TOKEN = randomBytes(16).toString("hex");

  const { adminClient } = await import("../admin");
  const { deliverDue, listUndelivered } = await import("../deliver");
  const { removeEndpoint, saveEndpoint } = await import("../endpoints");
  const { decodeSecret, sign } = await import("../sign");
  const { handleTick } = await import("../tick");
  const admin = adminClient();

  async function change(input: ThreadChange) {
    if (input.owner_bot_id) {
      threads.set(input.changed_thread_id, {
        owner: input.owner_bot_id,
        thread_id: input.changed_thread_id,
        state: input.new_state,
        state_version: input.new_state_version,
        waiting_for: input.new_waiting_for,
        next_action: { tool: input.new_state === "waiting" ? "plan" : "reply", args: { thread_id: input.changed_thread_id } },
      });
    }
    const { data, error } = await admin.rpc("enqueue_webhook", input);
    assert.equal(error, null);
    return data as string | null;
  }
  const base = { owner_bot_id: botA, title: "Add CSV export", new_waiting_for: null };
  const makeDue = (id: string) => sql(`update public.webhook_outbox set next_attempt_at = now() where id = '${id}'`);
  const step = (text: string) => console.log(`ok  ${text}`);

  const example = '{"type":"approval.needed","id":"evt_01J9","occurred_at":"2026-12-28T17:04:11Z","thread":{"id":"thr_7f3a","title":"Add CSV export","state":"waiting","waiting_for":"approval","state_version":3},"next":{"tool":"plan","args":{"thread_id":"thr_7f3a"}}}';
  assert.equal(
    sign(Buffer.from("example-only-not-a-real-secret!!"), "evt_01J9", 1798477451, example),
    "v1,FAxZp18CrDyt3TdIqQKl2H6+XboivixrNLoZsGS5Fk8=",
  );
  step("the signature matches the example in the plan");

  for (const url of [`http://${botHost}/a`, "https://example.com/a", `https://user:pass@${botHost}/a`, `https://${botHost}.example.com/a`]) {
    assert.deepEqual(await saveEndpoint(botA, url, "key"), { error: "url_not_allowed" });
  }
  assert.deepEqual(await saveEndpoint(botA, `https://${botHost}/a`, "bad\nkey"), { error: "invalid_key" });
  const savedA = await saveEndpoint(botA, `https://${botHost}/a`, "routine-key-a");
  const savedB = await saveEndpoint(botB, `https://${botHost}/b`, "routine-key-b");
  assert.ok(savedA.signingSecret && savedB.signingSecret);
  assert.ok(!(await sql("select * from public.webhook_endpoints")).includes("routine-key"));
  step("only allowlisted HTTPS addresses are saved, and keys are sealed at rest");

  assert.equal(await change({ ...base, changed_thread_id: "thr_quiet", new_state: "queued", new_state_version: 1 }), null);
  assert.equal(await change({ ...base, changed_thread_id: "thr_quiet", new_state: "running", new_state_version: 2 }), null);
  assert.equal(await change({ ...base, changed_thread_id: "thr_quiet", new_state: "canceled", new_state_version: 3, canceled_by_owner_bot: true }), null);
  assert.equal(await change({ ...base, owner_bot_id: null, changed_thread_id: "thr_owner", new_state: "done", new_state_version: 1 }), null);
  await sql(`begin; select public.enqueue_webhook('${botA}', 'thr_rollback', 't', 'done', null, 1); rollback;`);
  assert.equal(await sql("select count(*) from public.webhook_outbox"), "0");
  step("nothing is queued for quiet changes, threads without a bot, or a rolled back change");

  const waiting = { ...base, changed_thread_id: "thr_1", new_state: "waiting", new_waiting_for: "approval", new_state_version: 3 } as const;
  const first = await change(waiting);
  assert.ok(first);
  assert.equal(await change({ ...waiting, bot_may_approve: true }), null);
  await Promise.all([deliverDue(), deliverDue(), deliverDue()]);
  assert.equal(received.length, 1);
  const [event] = received;
  assert.equal(event.path, "/a");
  assert.equal(event.headers.authorization, "Bearer routine-key-a");
  assert.equal(event.headers["webhook-id"], first);
  assert.equal(
    event.headers["webhook-signature"],
    sign(decodeSecret(savedA.signingSecret), first, Number(event.headers["webhook-timestamp"]), event.raw),
  );
  const body = JSON.parse(event.raw);
  assert.deepEqual({ ...body, occurred_at: null }, {
    type: "approval.needed", id: first, occurred_at: null,
    thread: { id: "thr_1", title: "Add CSV export", state: "waiting", waiting_for: "approval", state_version: 3 },
    next: { tool: "plan", args: { thread_id: "thr_1" } },
  });
  assert.match(body.occurred_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  step("one change sends one signed event, only to the owning bot, even with three senders at once");

  const bot = new SimulatedBot(botA);
  bot.wake(event.raw);
  await sql(`update public.webhook_outbox set delivery = 'pending', attempts = 1, next_attempt_at = now() where id = '${first}'`);
  await deliverDue();
  assert.equal(received.length, 2);
  assert.equal(received[1].headers["webhook-id"], first);
  assert.equal(received[1].raw, event.raw);
  bot.wake(received[1].raw);
  assert.deepEqual(bot.actions, ["thr_1@3:plan"]);
  await change({ ...base, changed_thread_id: "thr_1", new_state: "done", new_state_version: 6 });
  await deliverDue();
  bot.wake(received[2].raw);
  bot.wake(event.raw);
  assert.deepEqual(bot.actions, ["thr_1@3:plan", "thr_1@6:reply"]);
  assert.equal(bot.statusCalls, 4);
  step("a bot following the skill confirms with status and ignores duplicate and late events");

  received.length = 0;
  answer = 503;
  const retried = await change({ ...base, changed_thread_id: "thr_2", new_state: "failed", new_state_version: 4 });
  assert.ok(retried);
  for (const minutes of [5, 15, 60, 360]) {
    assert.equal((await deliverDue()).retrying, 1);
    const wait = Number(await sql(`select extract(epoch from next_attempt_at - now()) from public.webhook_outbox where id = '${retried}'`));
    assert.ok(Math.abs(wait - minutes * 60) < 20, `expected ${minutes} minutes, got ${wait} seconds`);
    assert.equal((await deliverDue()).claimed, 0);
    await makeDue(retried);
  }
  assert.equal((await deliverDue()).undelivered, 1);
  assert.equal(received.length, 5);
  assert.deepEqual([...new Set(received.map((item) => item.headers["webhook-id"]))], [retried]);
  const [lost] = await listUndelivered();
  assert.deepEqual([lost.id, lost.attempts, lost.last_status, lost.last_error], [retried, 5, 503, "not_accepted"]);
  step("retries wait 5 min, 15 min, 1 h and 6 h with the same id, then the event is undelivered");

  received.length = 0;
  answer = 302;
  await change({ ...base, changed_thread_id: "thr_3", new_state: "done", new_state_version: 2 });
  assert.equal((await deliverDue()).retrying, 1);
  assert.deepEqual(received.map((item) => item.path), ["/a"]);
  step("redirects are not followed");

  answer = 200;
  received.length = 0;
  await change({ ...base, owner_bot_id: botB, changed_thread_id: "thr_4", new_state: "waiting", new_waiting_for: "reply", new_state_version: 2 });
  process.env.ANVIL_WEBHOOK_HOSTS = "elsewhere.example";
  assert.equal((await deliverDue()).retrying, 1);
  assert.equal(received.length, 0);
  process.env.ANVIL_WEBHOOK_HOSTS = botHost;
  await sql("update public.webhook_outbox set next_attempt_at = now() where thread_id = 'thr_4'");
  assert.equal((await deliverDue()).delivered, 1);
  assert.equal(received[0].path, "/b");
  assert.equal(received[0].headers.authorization, "Bearer routine-key-b");
  assert.equal(JSON.parse(received[0].raw).type, "input.needed");
  step("a host removed from the allowlist stops receiving, and the other bot gets its own event");

  received.length = 0;
  const orphan = await change({ ...base, owner_bot_id: botB, changed_thread_id: "thr_5", new_state: "canceled", new_state_version: 3 });
  await removeEndpoint(botB);
  await deliverDue();
  assert.equal(received.length, 0);
  assert.equal(await sql(`select delivery || ':' || last_error from public.webhook_outbox where id = '${orphan}'`), "undelivered:endpoint_removed");
  step("removing an endpoint stops its pending events");

  const interrupted = await change({ ...base, changed_thread_id: "thr_6", new_state: "done", new_state_version: 2 });
  await admin.rpc("claim_webhooks", { max_events: 10 });
  assert.equal((await deliverDue()).claimed, 0);
  await makeDue(interrupted!);
  assert.equal((await deliverDue()).delivered, 1);
  step("an event claimed by a sender that died is sent again after its lease");

  await change({ ...waiting, changed_thread_id: "thr_7", bot_may_approve: true });
  received.length = 0;
  const tick = (token?: string) => handleTick(new Request("https://anvil.test", {
    method: "POST", headers: token ? { authorization: `Bearer ${token}` } : {},
  }));
  assert.equal((await tick()).status, 401);
  assert.equal((await tick("wrong")).status, 401);
  assert.equal(received.length, 0);
  assert.equal((await (await tick(process.env.ANVIL_SWEEPER_TOKEN)).json()).delivered, 1);
  assert.equal(JSON.parse(received[0].raw).type, "plan.ready");
  step("the sweeper tick needs its token");

  for (const role of ["anon", "authenticated"]) {
    const headers = { authorization: `Bearer ${jwt(role)}`, "content-type": "application/json" };
    for (const [path, method, payload] of [
      ["webhook_endpoints", "GET"], ["webhook_outbox", "GET"], ["rpc/claim_webhooks", "POST", '{"max_events":1}'],
      ["rpc/enqueue_webhook", "POST", JSON.stringify(waiting)],
      ["rpc/settle_webhook", "POST", '{"event_id":"x","settled_attempt":1,"accepted":true,"response_status":200,"failure":null}'],
    ]) {
      const response = await fetch(`${postgrestUrl}/${path}`, { method, headers, body: payload });
      assert.ok([401, 403].includes(response.status), `${role} got ${response.status} from ${path}`);
    }
  }
  step("browser roles cannot read or call anything");
}

let botServer: Awaited<ReturnType<typeof startBotServer>> | undefined;
try {
  [botServer] = await Promise.all([
    startBotServer(),
    startDatabase(),
    new Promise<void>((resolve) => databaseProxy.listen(0, "127.0.0.1", resolve)),
  ]);
  const { port } = botServer.address() as AddressInfo;
  console.log(`Setup finished after ${Math.round(performance.now() / 1000)} s`);
  await scenarios(`localhost:${port}`, `http://127.0.0.1:${(databaseProxy.address() as AddressInfo).port}`);
} finally {
  botServer?.close();
  botServer?.closeAllConnections();
  databaseProxy.close();
  databaseProxy.closeAllConnections();
  cleanup();
}
