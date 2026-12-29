import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const TOOLS = ["approve", "artifacts", "cancel", "create_thread", "plan", "reply", "request_changes", "status"];

const bots = {
  delegated: { expires: 3_600_000, canApprove: true },
  plain: { expires: 3_600_000, canApprove: false },
  expired: { expires: -1_000, canApprove: true },
};
for (const bot of Object.values(bots)) bot.token = randomBytes(32).toString("base64url");

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
}

const port = await freePort();
const origin = `http://127.0.0.1:${port}`;
const endpoint = new URL("/api/mcp", origin);
const clients = [];

function start() {
  const env = {
    ...process.env,
    ANVIL_FAKE_WORKER: "1",
    ANVIL_FAKE_BOTS: JSON.stringify(
      Object.entries(bots).map(([id, { token, expires, canApprove }]) => ({
        id,
        name: id,
        token_sha256: createHash("sha256").update(token).digest("hex"),
        expires_at: new Date(Date.now() + expires).toISOString(),
        can_approve: canApprove,
      })),
    ),
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:9",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "e2e",
  };
  delete env.VERCEL;
  return spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], {
    env,
    stdio: ["ignore", "ignore", "inherit"],
  });
}

async function ready(app) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (app.exitCode !== null) throw new Error(`The app exited with ${app.exitCode}`);
    try {
      await fetch(endpoint);
      return;
    } catch {
      await sleep(100);
    }
  }
  throw new Error("The app did not start");
}

async function connect(token, mode) {
  const client = new Client({ name: "anvil-e2e", version: "1.0.0" }, { versionNegotiation: { mode } });
  clients.push(client);
  await client.connect(
    new StreamableHTTPClientTransport(endpoint, {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

async function call(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  assert.ok(!result.isError, `${name}: ${JSON.stringify(result.structuredContent)}`);
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  return result.structuredContent;
}

async function refused(client, code, name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  assert.equal(result.isError, true, `${name} should be refused with ${code}`);
  assert.equal(result.structuredContent.code, code);
  for (const key of ["message", "retryable", "current_state"]) assert.ok(key in result.structuredContent);
  return result.structuredContent;
}

async function until(client, thread_id, state) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const [thread] = (await call(client, "status", { thread_id })).threads;
    if (thread.state === state) return thread;
    assert.ok(["queued", "running"].includes(thread.state), `expected ${state}, got ${thread.state}`);
    await sleep(100);
  }
  throw new Error(`${thread_id} never reached ${state}`);
}

const create = (client, prompt, extra = {}) => call(client, "create_thread", { prompt, profile: "code", ...extra });

async function checkDoor() {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
  for (const token of [null, "wrong", bots.expired.token]) {
    for (const method of ["GET", "POST", "DELETE"]) {
      const response = await fetch(endpoint, {
        method,
        headers: { ...headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: method === "POST" ? body : undefined,
      });
      assert.equal(response.status, 401);
      assert.equal((await response.json()).code, "unauthorized");
    }
  }
  for (const path of ["/api", "/api/mcp/other", "/api/mcpx", "/api/other"]) {
    const response = await fetch(new URL(path, origin), {
      headers: { Authorization: `Bearer ${bots.delegated.token}` },
      redirect: "manual",
    });
    assert.equal(response.status, 401, path);
  }
  const get = await fetch(endpoint, { headers: { Authorization: `Bearer ${bots.delegated.token}` } });
  assert.equal(get.status, 405);
}

async function checkAnswer(client) {
  const { thread_id, state } = await create(client, "Why is the sky blue?");
  assert.equal(state, "queued");
  const done = await until(client, thread_id, "done");
  assert.ok(done.response);
  assert.deepEqual(done.outputs, {});
  assert.deepEqual((await call(client, "artifacts", { thread_id })).artifacts, []);
  await refused(client, "no_plan", "plan", { thread_id });
  await refused(client, "invalid_state", "cancel", { thread_id });

  await call(client, "reply", { thread_id, message: "Go on" });
  const continued = await until(client, thread_id, "done");
  assert.match(continued.response, /Go on/);
  assert.ok(continued.state_version > done.state_version);
}

async function checkReply(client) {
  const { thread_id } = await create(client, "script:question");
  const waiting = await until(client, thread_id, "waiting");
  assert.equal(waiting.waiting_for, "reply");
  assert.equal(waiting.next_action.tool, "reply");
  assert.ok((await call(client, "status")).threads.some((thread) => thread.thread_id === thread_id));
  await call(client, "reply", { thread_id, message: "Option B" });
  assert.match((await until(client, thread_id, "done")).response, /Option B/);
}

async function checkApproval(client) {
  const { thread_id } = await create(client, "Change <b>it</b>", { ask_first: true });
  const waiting = await until(client, thread_id, "waiting");
  assert.equal(waiting.waiting_for, "approval");
  assert.equal(waiting.next_action.tool, "plan");
  await refused(client, "approval_pending", "reply", { thread_id, message: "Yes" });

  const first = await call(client, "plan", { thread_id });
  assert.equal(createHash("sha256").update(first.html).digest("hex"), first.sha256);
  assert.ok(!first.html.includes("<b>"));
  await call(client, "request_changes", {
    thread_id,
    plan_version: first.plan_version,
    comments: [{ section_id: "steps", text: "Add a check" }],
  });
  await until(client, thread_id, "waiting");

  const second = await call(client, "plan", { thread_id });
  assert.equal(second.plan_version, 2);
  assert.notEqual(second.sha256, first.sha256);
  assert.equal((await call(client, "plan", { thread_id, plan_version: 1, format: "summary" })).html, null);
  await refused(client, "version_not_found", "plan", { thread_id, plan_version: 9 });
  await refused(client, "stale_plan", "approve", { thread_id, plan_version: 1, plan_sha256: first.sha256 });
  await refused(client, "stale_plan", "approve", { thread_id, plan_version: 2, plan_sha256: first.sha256 });

  const decision = { thread_id, plan_version: 2, plan_sha256: second.sha256 };
  const approval = await call(client, "approve", decision);
  assert.equal(approval.state, "queued");
  assert.equal(approval.approved_by, "delegated");
  assert.ok(approval.on_behalf_of && approval.delegation_id);
  await refused(client, "invalid_state", "approve", decision);
  await until(client, thread_id, "done");
}

async function checkNotDelegated(client) {
  const { thread_id } = await create(client, "Change it", { ask_first: true });
  await until(client, thread_id, "waiting");
  const { plan_version, sha256, review_url } = await call(client, "plan", { thread_id });
  const refusal = await refused(client, "not_delegated", "approve", { thread_id, plan_version, plan_sha256: sha256 });
  assert.equal(refusal.review_url, review_url);
  assert.equal(refusal.current_state, "waiting");
  await refused(client, "not_delegated", "request_changes", {
    thread_id,
    plan_version,
    comments: [{ section_id: "goal", text: "No" }],
  });
  await call(client, "cancel", { thread_id });
}

async function checkFilesAndFailure(client) {
  const files = await create(client, "script:files");
  const done = await until(client, files.thread_id, "done");
  assert.deepEqual(done.outputs, { checked: true, count: 2 });
  const { artifacts } = await call(client, "artifacts", { thread_id: files.thread_id, type: "application/json" });
  assert.equal(artifacts.length, 1);
  const body = Buffer.from(await (await fetch(artifacts[0].url)).arrayBuffer());
  assert.equal(body.length, artifacts[0].size);
  assert.equal(createHash("sha256").update(body).digest("hex"), artifacts[0].sha256);

  const failing = await create(client, "script:failure");
  assert.ok((await until(client, failing.thread_id, "failed")).failure);
  await call(client, "reply", { thread_id: failing.thread_id, message: "Again" });
  assert.equal((await until(client, failing.thread_id, "done")).failure, null);
}

async function checkRules(client, stranger) {
  const { thread_id } = await create(client, "Stop me");
  assert.equal((await call(client, "cancel", { thread_id })).state, "canceled");
  await sleep(800);
  assert.equal((await call(client, "status", { thread_id })).threads[0].state, "canceled");
  await refused(client, "invalid_state", "reply", { thread_id, message: "Go" });
  for (const [name, args] of [
    ["status", {}],
    ["plan", {}],
    ["approve", { plan_version: 1, plan_sha256: "0".repeat(64) }],
    ["request_changes", { plan_version: 1, comments: [{ section_id: "goal", text: "No" }] }],
    ["reply", { message: "Hi" }],
    ["artifacts", {}],
    ["cancel", {}],
  ]) {
    await refused(stranger, "not_found", name, { thread_id, ...args });
  }
  assert.ok(!(await call(stranger, "status")).threads.some((thread) => thread.thread_id === thread_id));

  const key = { idempotency_key: "same" };
  const original = await create(client, "Once", key);
  assert.equal((await create(client, "Once", key)).thread_id, original.thread_id);
  await refused(client, "idempotency_conflict", "create_thread", { prompt: "Twice", profile: "code", ...key });
  await refused(client, "project_not_found", "create_thread", { prompt: "Hi", profile: "code", project: "nope" });
  await refused(client, "access_not_allowed", "create_thread", { prompt: "Hi", profile: "code", access: "write" });
  await refused(client, "invalid_input", "create_thread", { prompt: "Hi", profile: "code", surprise: true });
  await refused(client, "invalid_input", "create_thread", { profile: "code" });
}

const app = start();
const exited = once(app, "exit");
const stop = () => app.kill("SIGTERM");
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    stop();
    process.exit(1);
  });
}

try {
  await ready(app);
  await checkDoor();
  for (const mode of ["auto", "legacy"]) {
    const client = await connect(bots.delegated.token, mode);
    assert.deepEqual((await client.listTools()).tools.map(({ name }) => name).sort(), TOOLS);
    await checkAnswer(client);
    await checkReply(client);
    await checkApproval(client);
    console.log(`passed with protocol ${client.getNegotiatedProtocolVersion()}`);
  }
  const [client] = clients;
  const stranger = await connect(bots.plain.token, "auto");
  await checkNotDelegated(stranger);
  await checkFilesAndFailure(client);
  await checkRules(client, stranger);
  console.log("mcp e2e passed");
} finally {
  await Promise.allSettled(clients.map((client) => client.close()));
  stop();
  await exited;
}
