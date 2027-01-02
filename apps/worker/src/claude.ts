import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as after } from "node:timers/promises";
import { query, type SDKAssistantMessageError, type SDKResultMessage, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { agentNames, efforts, models, readChoice, type FinishReport, type ModelChoice } from "@anvil/protocol";
import { ClaudeConversation, handOverConfig } from "../lifecycle/index.js";
import { nothingLeft, SignInError, type AgentAnswer, type AgentRun, type AgentRuntime } from "./agent.js";
import { callsOf, eventsOf } from "./claude-messages.js";
import { readClaudeToken } from "./credentials.js";
import {
  agentEnvironment,
  assertNothingOutranks,
  assertProcessIsolation,
  removeOutranking,
  type AgentUser,
} from "./environment.js";
import { FIRST_TO_END } from "./isolated.js";
import { assertManagedSettings, installManagedSettings } from "./managed-settings.js";
import { allowedNames, serveTools } from "./tools.js";

// Waiting for a process is a tool too, and Claude Code stops one that is silent for five minutes when it has no limit.
const TOOL_LIMIT = 100_000_000;
const SETTINGS_LIMIT = 10_000;
const INTERRUPT_LIMIT = 5_000;
const ANSWER_LIMIT = 60_000;
const CANCEL_LIMIT = 5_000;

// Claude does not take the token of the account, so no other try would work.
const REFUSED = new Set<SDKAssistantMessageError | undefined>([
  "authentication_failed",
  "oauth_org_not_allowed",
  "account_on_hold",
  "verification_required",
  "billing_error",
]);

const ALLOWED_TOOLS = [
  "Agent",
  "Bash",
  "Edit",
  "Glob",
  "Grep",
  "NotebookEdit",
  "Read",
  "Skill",
  "WebFetch",
  "WebSearch",
  "Write",
];
const DISALLOWED_TOOLS = ["AskUserQuestion", "Workflow"];
const EDITING_TOOLS = ["Edit", "NotebookEdit", "Write"];

const userMessage = (content: string, uuid: string = randomUUID()): SDKUserMessage => ({
  type: "user",
  uuid: uuid as SDKUserMessage["uuid"],
  parent_tool_use_id: null,
  priority: "next",
  message: { role: "user", content },
});

type Refusal = { rejected: boolean; until: number | undefined; session: boolean };

function reportOf(message: SDKResultMessage, limit: Refusal): FinishReport {
  if (message.subtype === "success" && !message.is_error && message.result.trim()) {
    return { outcome: "done", response: message.result };
  }
  const status = "api_error_status" in message ? message.api_error_status : null;
  const limited = limit.rejected || status === 429;
  const refused = limit.session || status === 401;
  const detail = message.subtype === "success" ? message.result : message.errors.join("; ");
  return {
    outcome: "failed",
    failure: {
      code: limited ? "rate_limited" : refused ? "session_failed" : "agent_error",
      message: detail || "The agent ended without a response",
      ...(limited && limit.until ? { resetsAt: new Date(limit.until * 1000).toISOString() } : {}),
    },
  };
}

type Claude = { user: AgentUser; token: string; conversation: ClaudeConversation };

async function run(
  { user, token, conversation }: Claude,
  { desktop, repository, secrets, prompt, chosen, instructions, taken, signal, session, tools, planning, inbox, checkInbox, observe, calls }: AgentRun,
): Promise<AgentAnswer> {
  if (chosen.now.agent !== "claude") throw new Error("This thread is not one of Claude");
  const choice = chosen.now;
  const abort = new AbortController();
  const stop = () => abort.abort();
  const ended = new AbortController();
  const end = () => ended.abort();
  const handed = new Set<string>();
  // Of those, the ones without an answer, the ones that Claude Code began with, and the ones it dropped before that.
  const open = new Set<string>();
  const begun = new Set<string>();
  const dropped = new Set<string>();
  let emptied = false;
  let started = false;
  const limit: Refusal = { rejected: false, until: undefined, session: false };

  // Claude Code reads what comes during its work between two steps, and starts another answer for the rest.
  async function* input() {
    // The Agent SDK asks for the first message before query() returns.
    await Promise.resolve();
    await readApplied();
    if (prompt) yield userMessage(prompt);
    for (;;) {
      for (const message of inbox.unread()) {
        const { id, text } = message;
        if (handed.has(id)) continue;
        await change(readChoice(message));
        // Somebody took it back meanwhile.
        if (!inbox.unread().includes(message)) continue;
        handed.add(id);
        open.add(id);
        yield userMessage(text, id);
      }
      if (ended.signal.aborted) return;
      if (inbox.unread().every(({ id }) => handed.has(id))) await inbox.arrival(ended.signal);
    }
  }

  // Claude Code can say no and still drop the message, when it had not put it in its queue yet. It tells that later. The
  // types of the Agent SDK have neither of the two.
  async function takeBack(id: string) {
    if (handed.has(id) && !dropped.has(id)) {
      const { cancelAsyncMessage } = messages as { cancelAsyncMessage?: (id: string) => Promise<boolean> };
      const canceled = await Promise.race([
        cancelAsyncMessage?.call(messages, id).catch(() => false),
        after(CANCEL_LIMIT, false, { signal: ended.signal, ref: false }).catch(() => false),
      ]);
      if (!canceled && !dropped.has(id)) return false;
    }
    open.delete(id);
    // Claude Code says nothing about a message it will not answer, so nobody else ends the turn.
    setImmediate(() => {
      if (open.size || inbox.unread().length || (!report && prompt)) return;
      emptied = !report;
      end();
    });
    return true;
  }

  function follow(message: unknown) {
    const { type, command_uuid: id, state } = message as { type: string; command_uuid?: string; state?: string };
    if (type !== "command_lifecycle" || !id) return;
    if (state === "started") begun.add(id);
    if (state === "cancelled" && !begun.has(id)) dropped.add(id);
  }

  // All at once, so that Claude never answers with half of a choice. If it is refused, the calls say what was used.
  async function change(wanted: ModelChoice | null) {
    const { now } = chosen;
    if (wanted?.agent !== "claude" || (wanted.model === now.model && wanted.effort === now.effort && wanted.fast === now.fast)) return;
    try {
      await messages.applyFlagSettings({ model: models[wanted.model].id, effortLevel: wanted.effort, fastMode: wanted.fast });
      chosen.now = wanted;
    } catch (error) {
      console.error(`The model could not be changed: ${error instanceof Error ? error.message : "unknown"}`);
    }
    await readApplied();
  }

  // The answer has it, but the types of the Agent SDK do not.
  async function readApplied() {
    const { getSettings } = messages as { getSettings?: () => Promise<{ applied?: { effort?: unknown } }> };
    const answer = await Promise.race([
      getSettings?.call(messages).catch(() => undefined),
      after(SETTINGS_LIMIT, undefined, { signal: ended.signal, ref: false }).catch(() => undefined),
    ]);
    measured.applied(efforts.find((level) => level === answer?.applied?.effort) ?? null, chosen.now.fast);
  }

  let report: FinishReport | null = null;
  const measured = callsOf(calls);
  const served = await serveTools(tools);
  conversation.onRead = (holds) => inbox.read(holds(inbox.unread().map(({ id }) => id)));
  inbox.heldBy(takeBack);
  const messages = query({
    prompt: input(),
    options: {
      abortController: abort,
      cwd: user.workspace,
      env: agentEnvironment(user, desktop, repository, token, secrets.file),
      model: models[choice.model].id,
      effort: choice.effort,
      settings: { fastMode: choice.fast },
      includePartialMessages: true,
      sessionStore: conversation.store,
      sessionStoreFlush: "eager",
      ...(session.sessionId ? { resume: session.sessionId } : {}),
      settingSources: [],
      strictMcpConfig: true,
      systemPrompt: { type: "preset", preset: "claude_code", append: instructions },
      permissionMode: "default",
      mcpServers: { [served.name]: { type: "http", url: served.url, headers: served.headers, timeout: TOOL_LIMIT } },
      allowedTools: [
        ...ALLOWED_TOOLS.filter((name) => !planning || !EDITING_TOOLS.includes(name)),
        ...allowedNames(tools),
      ],
      disallowedTools: planning ? [...DISALLOWED_TOOLS, ...EDITING_TOOLS] : DISALLOWED_TOOLS,
      spawnClaudeCodeProcess: ({ command, args, cwd, env, signal }) => {
        handOverConfig(env, user);
        return spawn("choom", [...FIRST_TO_END, command, ...args], {
          cwd,
          env,
          signal,
          uid: user.uid,
          gid: user.gid,
          stdio: ["pipe", "pipe", "ignore"],
        });
      },
    },
  });

  let interrupted: NodeJS.Timeout | undefined;
  let silent: NodeJS.Timeout | undefined;
  const interrupt = () => {
    interrupted = setTimeout(stop, INTERRUPT_LIMIT);
    messages.interrupt().catch(stop);
  };
  signal.addEventListener("abort", stop);
  taken.addEventListener("abort", interrupt);

  try {
    for await (const message of messages) {
      if (message.type === "stream_event") clearTimeout(silent);
      follow(message);
      if ("session_id" in message && message.session_id) await session.began(message.session_id);
      if (message.type === "system" && message.subtype === "mirror_error") await session.lostEntries();
      observe(eventsOf(message));
      measured.observe(message);
      if (message.type === "assistant") {
        started = true;
        limit.session = REFUSED.has(message.error);
      }
      if (message.type === "rate_limit_event") {
        limit.rejected = message.rate_limit_info.status === "rejected";
        limit.until = message.rate_limit_info.resetsAt;
      }
      if (message.type !== "result") continue;

      const answered = message.user_message_uuids ?? [];
      const latest = reportOf(message, limit);
      if (!report || latest.outcome === "done" || answered.some((id) => handed.has(id))) report = latest;
      inbox.read(answered);
      open.clear();
      for (const { id } of inbox.unread()) if (handed.has(id)) open.add(id);
      if (taken.aborted) {
        // Claude Code would go on with the messages it still holds. They wait until control is back.
        if (inbox.unread().some(({ id }) => handed.has(id))) stop();
        end();
        continue;
      }
      if (report.outcome === "done") await checkInbox();
      if (report.outcome === "failed" || !inbox.unread().length) end();
      else {
        // A message that Claude Code answered by itself, such as a command, never shows up in the conversation.
        clearTimeout(silent);
        silent = setTimeout(() => {
          inbox.read([...handed]);
          end();
        }, ANSWER_LIMIT);
      }
    }
  } catch (error) {
    if (signal.aborted || (!report && !taken.aborted && !emptied)) throw error;
  } finally {
    clearTimeout(interrupted);
    clearTimeout(silent);
    end();
    conversation.onRead = undefined;
    inbox.heldBy(null);
    served.close();
    signal.removeEventListener("abort", stop);
    taken.removeEventListener("abort", interrupt);
  }

  if (emptied) report = nothingLeft(agentNames.claude);
  if (taken.aborted && report?.outcome !== "done") return { report: null, started };
  if (!report) throw new Error("The agent stopped without a result");
  return { report, started };
}

// Claude Code with the Agent SDK, which signs in with the token of a Claude account.
export function claudeRuntime(user: AgentUser): AgentRuntime {
  let token = "";
  let conversation: ClaudeConversation | undefined;

  return {
    agent: "claude",
    async prepare() {
      await removeOutranking(user);
      await installManagedSettings();
      await assertNothingOutranks(user);
      await assertManagedSettings();
      await assertProcessIsolation(user);
    },
    async signIn({ claude }) {
      if (!claude) throw new SignInError("No token is stored for this account");
      return (token = await readClaudeToken(claude));
    },
    conversation: (place) => (conversation = new ClaudeConversation(place)),
    run(asked) {
      if (!conversation) throw new Error("The session is not open");
      return run({ user, token, conversation }, asked);
    },
  };
}
