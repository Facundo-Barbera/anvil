import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { setTimeout as after } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import path from "node:path";
import { agentNames, readChoice, type AgentModel, type FinishReport, type ModelChoice } from "@anvil/protocol";
import { writeAs } from "../lifecycle/run-as.js";
import { AcpError, acpConnection, AUTH_REQUIRED, type ConfigOption, type Initialized, type Opened, type PromptAnswer, type SessionUpdate } from "./acp.js";
import { nothingLeft, type AgentAnswer, type AgentRun, type AgentRuntime } from "./agent.js";
import { readOpenCodeAccount } from "./credentials.js";
import { assertProcessIsolation, commandEnvironment, type AgentUser } from "./environment.js";
import { FIRST_TO_END, SANDBOX } from "./isolated.js";
import { OpenCodeConversation } from "./opencode-conversation.js";
import { eventsOfUpdates } from "./opencode-events.js";
import { serveTools, type ToolServer } from "./tools.js";

const INSTALL = fileURLToPath(new URL("../../scripts/opencode.sh", import.meta.url));
const SHELL = fileURLToPath(new URL("../setup/shell/bash", import.meta.url));
const COMMAND = "/opt/opencode/opencode";

const CANCEL_LIMIT = 5_000;
// OpenCode tries again by itself when a model is busy. A pause longer than this is a limit that is used up, and the
// thread says so instead of looking as if it works.
const LONGEST_PAUSE = 60_000;

const NAME = agentNames.opencode;
const GO_ON = "Continue with the work.";
const READ_ON = "Continue with the messages that you just got.";

type Limit = { message: string; until?: string };

const failed = (code: "rate_limited" | "session_failed" | "agent_error", message: string, until?: string): FinishReport => ({
  outcome: "failed",
  failure: { code, message, ...(until ? { resetsAt: until } : {}) },
});

const LIMITS = /^provider\.(rate-limit|quota|[\w-]*limit)$/;

function reportOf(error: unknown, limit: Limit | null): FinishReport {
  if (limit) return failed("rate_limited", limit.message, limit.until);
  if (!(error instanceof AcpError)) throw error;
  const { errorName = "", status, retryAfterMs } = error.data;
  const message = error.message.replace(/^Internal error: /, "");
  if (error.code === AUTH_REQUIRED || status === 401 || status === 403) return failed("session_failed", message);
  if (status === 429 || LIMITS.test(errorName)) {
    return failed("rate_limited", message, retryAfterMs ? new Date(Date.now() + retryAfterMs).toISOString() : undefined);
  }
  return failed("agent_error", `${NAME}: ${message}`);
}

// What the settings of Claude Code say for a thread, as far as OpenCode has it: nobody is asked anything, and nothing of
// the repository changes how OpenCode runs, except the instructions in its AGENTS.md.
const settings = (instructions: string, planning: boolean, { name, url, headers }: ToolServer) =>
  JSON.stringify({
    update: "disable",
    share: "disabled",
    automations: false,
    snapshots: false,
    shell: SHELL,
    instructions: [instructions],
    // Here and not in the request for the session, which cannot say that the agent calls these tools by themselves. Otherwise
    // it writes code that calls them, and the thread would show that code.
    mcp: { servers: { [name]: { type: "remote", url, headers, oauth: false, codemode: false } } },
    permissions: [
      { action: "*", resource: "*", effect: "allow" },
      { action: "question", resource: "*", effect: "deny" },
      { action: "read", resource: "/proc/*", effect: "deny" },
      ...(planning ? [{ action: "edit", resource: "*", effect: "deny" }] : []),
    ],
  });

type OpenCode = { user: AgentUser; key: string | null; conversation: OpenCodeConversation; command: string };

const modelOption = (options: ConfigOption[] | null | undefined) => options?.find(({ id }) => id === "model");

async function run(
  { user, key, conversation, command }: OpenCode,
  { desktop, repository, secrets, prompt, chosen, instructions, taken, signal, session, tools, planning, inbox, checkInbox, observe, calls, offers }: AgentRun,
): Promise<AgentAnswer> {
  if (chosen.now.agent !== "opencode") throw new Error("This thread is not one of OpenCode");
  signal.throwIfAborted();
  const told = path.join(user.home, ".anvil/opencode.md");
  await writeAs({ dir: user.home, user }, told, instructions);
  const served = await serveTools(tools);

  const child = spawn("choom", [...FIRST_TO_END, "bwrap", ...SANDBOX, command, "acp"], {
    cwd: user.workspace,
    env: {
      ...commandEnvironment(user, desktop, repository),
      OPENCODE_DB: conversation.database,
      OPENCODE_CONFIG_PROJECT_DISABLE: "1",
      OPENCODE_CONFIG_CONTENT: settings(told, planning, served),
      ...(key ? { OPENCODE_API_KEY: key } : {}),
      ...(secrets.file ? { BASH_ENV: secrets.file } : {}),
    },
    uid: user.uid,
    gid: user.gid,
    stdio: ["pipe", "pipe", "pipe"],
  });

  let sessionId = "";
  let model: string | null = null;
  let started = false;
  let firstAt = 0;
  let limit: Limit | null = null;
  // The messages that OpenCode got during its work and did not read yet, in their order.
  let given: string[] = [];
  const handed = new Set<string>();
  const events = eventsOfUpdates();
  let counting: Promise<void> | null = null;
  let costUsd = (await conversation.known()).costUsd;

  const learn = (options: ConfigOption[] | null | undefined) => {
    const option = modelOption(options);
    if (!option) return;
    model = typeof option.currentValue === "string" ? option.currentValue : model;
    // It puts the provider before each name. Its own says nothing here, and OpenCode Go has to stay apart.
    offers((option.options ?? []).map(({ value: id, name }): AgentModel => ({ id, name: name.replace(/^OpenCode \/ /, "") })));
  };

  async function markRead(ids: string[]) {
    if (!ids.length) return;
    const { read } = await conversation.known();
    await conversation.note({ read: [...read, ...ids] });
    inbox.read(ids);
  }

  // OpenCode does not say when it reads a message that it got during its work, but its database does.
  async function countRead() {
    const left = await conversation.waiting(sessionId);
    const done = given.slice(0, Math.max(0, given.length - left));
    given = given.slice(done.length);
    await markRead(done);
  }

  function retried({ nextRetryAt, error }: { nextRetryAt: string; error?: { type?: string; message?: string; status?: number } }) {
    const waitMs = Math.max(0, Date.parse(nextRetryAt) - Date.now());
    calls.add({ kind: "retry", model, waitMs: Math.round(waitMs), totalMs: Math.round(waitMs) });
    if (waitMs <= LONGEST_PAUSE || !(error?.status === 429 || LIMITS.test(error?.type ?? ""))) return;
    limit = { message: error?.message ?? "The model is out of limit", until: nextRetryAt };
    cancel();
  }

  const connection = acpConnection(child, (update: SessionUpdate) => {
    firstAt ||= Date.now();
    if (update.sessionUpdate === "config_option_update") return learn(update.configOptions);
    if (update.sessionUpdate === "usage_update" && update.cost?.currency === "USD") costUsd = update.cost.amount;
    const retry = update.sessionUpdate === "session_info_update" ? update._meta?.["opencode/retry"] : null;
    if (retry) retried(retry as Parameters<typeof retried>[0]);
    const happened = events.of(update);
    // A new text or tool is a new step, and OpenCode reads what it got between two of them.
    if (given.length && happened.some(({ type }) => type !== "returned")) {
      counting ??= countRead().catch((error: Error) => console.error(`The messages of OpenCode were not counted: ${error.message}`)).finally(() => (counting = null));
    }
    observe(happened);
  });

  let ending: NodeJS.Timeout | undefined;
  const kill = () => void child.kill("SIGKILL");
  function cancel() {
    if (sessionId) connection.notify("session/cancel", { sessionId });
    ending ??= setTimeout(kill, CANCEL_LIMIT);
  }
  const canceled = () => {
    clearTimeout(ending);
    ending = undefined;
  };

  // Returns what is wrong with the choice.
  async function change(wanted: ModelChoice | null): Promise<FinishReport | null> {
    if (wanted?.agent !== "opencode") return null;
    chosen.now = wanted;
    if (!wanted.model || wanted.model === model) return null;
    try {
      learn((await connection.request<Opened>("session/set_config_option", { sessionId, configId: "model", value: wanted.model })).configOptions);
      return null;
    } catch (error) {
      if (!(error instanceof AcpError)) throw error;
      const why = key ? "with this account" : "without an account. Its free models need none, and the others need the API key of an OpenCode account";
      return failed("agent_error", `${NAME} does not have the model ${wanted.model} ${why}. Send a message with another model to go on.`);
    }
  }

  async function open(steers: (can: boolean) => void) {
    const { agentCapabilities, _meta } = await connection.request<Initialized>("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: "anvil", version: "1.0.0" },
    });
    steers(_meta?.steering?.supported === true);
    const at = { cwd: user.workspace, mcpServers: [] };
    if (session.sessionId) {
      const method = agentCapabilities?.sessionCapabilities?.resume ? "session/resume" : "session/load";
      const { configOptions } = await connection.request<Opened>(method, { sessionId: session.sessionId, ...at });
      sessionId = session.sessionId;
      learn(configOptions);
    } else {
      const opened = await connection.request<Opened>("session/new", at);
      sessionId = opened.sessionId!;
      learn(opened.configOptions);
      costUsd = 0;
      await conversation.note({ sessionId, read: [], costUsd });
      await session.began(sessionId);
    }
  }

  // Gives OpenCode what people write while it works, until this prompt ends. An agent that cannot take a message then is
  // stopped, and gets it with the next prompt.
  async function steer(can: boolean, over: AbortSignal) {
    while (!over.aborted) {
      for (const message of inbox.unread()) {
        if (handed.has(message.id) || over.aborted) continue;
        const wrong = await change(readChoice(message));
        if (over.aborted) return;
        if (!inbox.unread().includes(message)) continue;
        // The next prompt fails with it.
        if (wrong || !can) return cancel();
        handed.add(message.id);
        const { outcome } = await connection
          .request<{ outcome: string }>("_session/steering", {
            sessionId,
            prompt: [{ type: "text", text: message.text }],
            _meta: { steering: { idleBehavior: "promptRequired" } },
          })
          .catch((error: unknown) => {
            if (error instanceof AcpError) return { outcome: "refused" };
            throw error;
          });
        if (outcome === "injected") given.push(message.id);
        else {
          handed.delete(message.id);
          return outcome === "refused" ? cancel() : undefined;
        }
      }
      if (inbox.unread().every(({ id }) => handed.has(id))) await inbox.arrival(over);
    }
  }

  async function ask(texts: string[], can: boolean) {
    const over = new AbortController();
    const askedAt = Date.now();
    firstAt = 0;
    const before = (await conversation.known()).costUsd;
    const answer = connection.request<PromptAnswer>("session/prompt", { sessionId, prompt: texts.map((text) => ({ type: "text", text })) });
    started = true;
    // A problem of the connection also ends the prompt, which then says it.
    const steering = steer(can, over.signal).catch(() => {});
    try {
      const { stopReason, usage } = await answer;
      const cachedTokens = usage?.cachedReadTokens ?? 0;
      const cacheWriteTokens = usage?.cachedWriteTokens ?? 0;
      const thinkingTokens = usage?.thoughtTokens ?? 0;
      if (usage) {
        calls.add({
          kind: "call",
          model,
          cachedTokens,
          cacheWriteTokens,
          inputTokens: usage.inputTokens + cachedTokens + cacheWriteTokens,
          outputTokens: usage.outputTokens + thinkingTokens,
          thinkingTokens,
          waitMs: (firstAt || Date.now()) - askedAt,
          totalMs: Date.now() - askedAt,
          costUsd: Math.max(0, costUsd - before),
        });
      }
      return stopReason;
    } finally {
      over.abort();
      canceled();
      await steering;
      observe(events.end());
      await conversation.note({ costUsd });
    }
  }

  // One that OpenCode has cannot be taken back.
  inbox.heldBy(async (id) => !handed.has(id));
  signal.addEventListener("abort", cancel);
  taken.addEventListener("abort", cancel);

  async function work(): Promise<AgentAnswer> {
    let can = false;
    await open((known) => (can = known));
    const unfit = await change(chosen.now);
    if (unfit) return { report: unfit, started };
    let texts = prompt ? [prompt] : [];
    for (;;) {
      const messages = inbox.unread().filter(({ id }) => !handed.has(id));
      for (const message of messages) {
        const wrong = await change(readChoice(message));
        if (wrong) {
          // It was read, or the next turn would fail with it again.
          await markRead([message.id]);
          return { report: wrong, started };
        }
      }
      const fresh = messages.filter((message) => inbox.unread().includes(message));
      texts.push(...fresh.map(({ text }) => text));
      if (!texts.length) return { report: nothingLeft(NAME), started };
      if (signal.aborted || taken.aborted) return { report: null, started };
      for (const { id } of fresh) handed.add(id);
      events.begin();
      const stopReason = await ask(texts, can);
      await markRead(fresh.map(({ id }) => id));
      if (limit) return { report: reportOf(null, limit), started };
      await counting;
      if (given.length) await countRead();
      if (signal.aborted || taken.aborted) return { report: null, started };
      if (given.length) {
        // They came too late for the last step, and OpenCode reads them with the next prompt.
        texts = [READ_ON];
        continue;
      }
      texts = [];
      if (stopReason === "cancelled") {
        texts = inbox.unread().length ? [] : [GO_ON];
        continue;
      }
      const response = events.text();
      if (stopReason === "refusal") return { report: failed("agent_error", response || "The model refused to answer"), started };
      if (!response.trim()) return { report: failed("agent_error", "The agent ended without a response"), started };
      await checkInbox();
      if (!inbox.unread().length) return { report: { outcome: "done", response }, started };
    }
  }

  try {
    return await work();
  } catch (error) {
    signal.throwIfAborted();
    if (taken.aborted) return { report: null, started };
    return { report: reportOf(error, limit), started };
  } finally {
    signal.removeEventListener("abort", cancel);
    taken.removeEventListener("abort", cancel);
    inbox.heldBy(null);
    canceled();
    served.close();
    // It ends by itself when its input does, and everything it started ends with it.
    const ended = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((resolve) => child.once("close", resolve));
    child.stdin.end();
    await Promise.race([ended, after(CANCEL_LIMIT, undefined, { ref: false })]);
    kill();
    await ended;
  }
}

// OpenCode over the Agent Client Protocol. It signs in with the key of an OpenCode account, and without one it has free models.
export function openCodeRuntime(user: AgentUser, command = COMMAND): AgentRuntime {
  let key: string | null = null;
  let conversation: OpenCodeConversation | undefined;

  return {
    agent: "opencode",
    async prepare() {
      if (command === COMMAND) {
        await promisify(execFile)("bash", [INSTALL]).catch((error: Error) => {
          throw new Error(`OpenCode could not be installed on this machine: ${error.message}`);
        });
      } else if (!existsSync(command)) throw new Error(`There is no OpenCode at ${command}`);
      await conversation?.forgetLogins();
      await assertProcessIsolation(user);
    },
    signIn: async ({ opencode }) => (key = opencode ? await readOpenCodeAccount(opencode) : null),
    conversation: (place) => (conversation = new OpenCodeConversation(user, place)),
    run(asked) {
      if (!conversation) throw new Error("The session is not open");
      return run({ user, key, conversation, command }, asked);
    },
  };
}
