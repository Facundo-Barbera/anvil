import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as after } from "node:timers/promises";
import { query, type SDKAssistantMessageError, type SDKMessage, type SDKResultMessage, type SDKUserMessage, type SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";
import { defaultChoice, efforts, models, readChoice, type FinishReport, type ModelChoice, type StoredChoice } from "@anvil/protocol";
import { claudeCalls } from "./claude-calls.js";
import { agentEnvironment, type AgentUser } from "./environment.js";
import { FIRST_TO_END } from "./isolated.js";
import { TOOL_SERVER } from "./managed-settings.js";
import type { ModelCallLog } from "./model-calls.js";
import { NOTHING_LEFT, type AgentEvent, type AgentRuntime, type Work, type Worked } from "./runtime.js";
import type { ThreadSession } from "./session.js";

type ClaudeOptions = {
  user: AgentUser;
  token: string;
  // What the turn starts with. A message can change it, and it stays for the rest of the turn.
  choice: StoredChoice;
  desktop: boolean;
  // As in owner/name.
  repository: string | null;
  // Bash runs this file before every command.
  secretsFile: string | null;
  session: ThreadSession;
  calls: ModelCallLog;
};

const SETTINGS_LIMIT = 10_000;
const INTERRUPT_LIMIT = 5_000;
const ANSWER_LIMIT = 60_000;
const CANCEL_LIMIT = 5_000;
const TOOL_LIMIT = 24 * 60 * 60_000;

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

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((block) => (block?.type === "text" ? block.text : `[${block?.type}]`)).join("\n")
      : "";

// What a message of Claude Code says of the work, without what its helpers do.
function* eventsOf(message: SDKMessage): Generator<AgentEvent> {
  if (message.type === "system" && message.subtype === "init") yield { type: "started" };
  if (message.type === "stream_event" && !message.parent_tool_use_id) {
    const { event } = message;
    if (event.type === "content_block_delta" && event.delta.type === "text_delta") yield { type: "text", text: event.delta.text };
  }
  if (message.type === "assistant" && !message.parent_tool_use_id) {
    for (const block of message.message.content) {
      if (block.type === "text" && block.text.trim()) yield { type: "said", text: block.text };
      if (block.type === "tool_use") yield { type: "tool", id: block.id, name: block.name, input: block.input as Record<string, unknown> };
    }
  }
  if (message.type === "user" && !message.parent_tool_use_id && Array.isArray(message.message.content)) {
    for (const block of message.message.content) {
      if (block.type === "tool_result") yield { type: "result", id: block.tool_use_id, output: textOf(block.content), failed: block.is_error === true };
    }
  }
}

// Claude Code writes to its queue when it takes a message, which is before the agent reads it.
function idsIn(entries: SessionStoreEntry[], ids: string[]) {
  const text = JSON.stringify(entries.filter(({ type }) => type !== "queue-operation"));
  return ids.filter((id) => text.includes(id));
}

// Claude Code, through the Agent SDK. Its conversation goes to the storage while it works.
export function claudeRuntime({ user, token, choice, desktop, repository, secretsFile, session, calls }: ClaudeOptions): AgentRuntime {
  const measured = claudeCalls(calls);
  const chosen: { now: ModelChoice } = { now: readChoice(choice) ?? defaultChoice };

  // A message that says so is the last thing of the session that the storage has.
  async function follow(message: SDKMessage) {
    if (message.type === "system" && message.subtype === "mirror_error") await session.remember({ incomplete: true });
    if ("session_id" in message && message.session_id) await session.remember({ sessionId: message.session_id });
  }

  return {
    holds: async (ids) => idsIn(await session.conversation(), ids),
    work: (turn) => work(turn),
  };

  async function work({ prompt, instructions, taken, signal, tools, planning, inbox, checkInbox, observe }: Work): Promise<Worked> {
    const abort = new AbortController();
    const stop = () => abort.abort();
    const ended = new AbortController();
    const end = () => ended.abort();
    const handed = new Set<string>();
    // Of those, the ones without an answer, the ones that Claude Code began with, and the ones it dropped before that.
    const open = new Set<string>();
    const begun = new Set<string>();
    const dropped = new Set<string>();
    let nothingLeft = false;
    let started = false;
    const limit: Refusal = { rejected: false, until: undefined, session: false };

    // Claude Code reads what comes during its work between two steps, and starts another answer for the rest.
    async function* input() {
      // The Agent SDK can ask for the first message before it has returned the query.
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
        nothingLeft = !report;
        end();
      });
      return true;
    }

    function followCommand(message: unknown) {
      const { type, command_uuid: id, state } = message as { type: string; command_uuid?: string; state?: string };
      if (type !== "command_lifecycle" || !id) return;
      if (state === "started") begun.add(id);
      if (state === "cancelled" && !begun.has(id)) dropped.add(id);
    }

    // All at once, so that Claude never answers with half of a choice. If it is refused, the calls say what was used.
    async function change(wanted: ModelChoice | null) {
      const { now } = chosen;
      if (!wanted || (wanted.model === now.model && wanted.effort === now.effort && wanted.fast === now.fast)) return;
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
    session.store.onStored = (entries) => {
      const unread = inbox.unread();
      if (unread.length) inbox.read(idsIn(entries, unread.map(({ id }) => id)));
    };
    inbox.heldBy(takeBack);
    const messages = query({
      prompt: input(),
      options: {
        abortController: abort,
        cwd: user.workspace,
        env: agentEnvironment(user, desktop, repository, token, secretsFile),
        model: models[chosen.now.model].id,
        effort: chosen.now.effort,
        settings: { fastMode: chosen.now.fast },
        includePartialMessages: true,
        sessionStore: session.store,
        sessionStoreFlush: "eager",
        ...(session.state.sessionId ? { resume: session.state.sessionId } : {}),
        settingSources: [],
        strictMcpConfig: true,
        systemPrompt: { type: "preset", preset: "claude_code", append: instructions },
        permissionMode: "default",
        mcpServers: {
          // Claude Code waits for the tools before the first prompt, and for an answer of one as long as it takes.
          [TOOL_SERVER]: { type: "http", url: tools.url, headers: { Authorization: `Bearer ${tools.token}` }, alwaysLoad: true, timeout: TOOL_LIMIT },
        },
        allowedTools: [
          ...ALLOWED_TOOLS.filter((name) => !planning || !EDITING_TOOLS.includes(name)),
          ...tools.names.map((name) => `mcp__${TOOL_SERVER}__${name}`),
        ],
        disallowedTools: planning ? [...DISALLOWED_TOOLS, ...EDITING_TOOLS] : DISALLOWED_TOOLS,
        spawnClaudeCodeProcess: ({ command, args, cwd, env, signal }) => {
          session.beforeStart(env);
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
        followCommand(message);
        await follow(message);
        for (const event of eventsOf(message)) observe(event);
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
      if (signal.aborted || (!report && !taken.aborted && !nothingLeft)) throw error;
    } finally {
      clearTimeout(interrupted);
      clearTimeout(silent);
      end();
      session.store.onStored = undefined;
      inbox.heldBy(null);
      signal.removeEventListener("abort", stop);
      taken.removeEventListener("abort", interrupt);
    }

    if (nothingLeft) report = NOTHING_LEFT;
    if (taken.aborted && report?.outcome !== "done") return { report: null, started };
    if (!report) throw new Error("The agent stopped without a result");
    return { report, started };
  }
}
