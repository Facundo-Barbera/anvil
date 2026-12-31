import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as after } from "node:timers/promises";
import { query, type SDKAssistantMessageError, type SDKMessage, type SDKResultMessage, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { OwnerControl } from "./control.js";
import { agentEnvironment, type AgentUser } from "./environment.js";
import { efforts, models, readChoice, type Effort, type FinishReport, type ModelChoice } from "@anvil/protocol";
import type { Inbox } from "./inbox.js";
import { FIRST_TO_END } from "./isolated.js";
import type { ThreadSession } from "./session.js";
import { allowedNames, toolServers, type WorkerTool } from "./tools.js";

type AgentRun = {
  user: AgentUser;
  claudeToken: string;
  desktop: boolean;
  // As in owner/name.
  repository: string | null;
  // The names go into the instructions, and Bash runs the file before every command.
  secrets: { names: string[]; file: string | null };
  prompt: string;
  // What the agent works with. A message can change it, and it stays for the rest of the turn.
  chosen: { now: ModelChoice };
  // What it is told about its machine.
  instructions: string;
  taken: AbortSignal;
  signal: AbortSignal;
  session: ThreadSession;
  tools: WorkerTool[];
  planning: boolean;
  inbox: Inbox;
  // Asks anvil for messages, right before the agent would end.
  checkInbox(): Promise<void>;
  observe(message: SDKMessage): void;
  // The effort that Claude Code applied, or null when it does not say, and whether fast mode was asked for.
  applied(effort: Effort | null, fast: boolean): void;
};

const SETTINGS_LIMIT = 10_000;
const INTERRUPT_LIMIT = 5_000;
const ANSWER_LIMIT = 60_000;
const CANCEL_LIMIT = 5_000;

const NOTHING_LEFT: FinishReport = { outcome: "done", response: "The message was removed before Claude read it, so there was nothing to do." };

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

export async function runAgent({
  prompt,
  control,
  prepare,
  ...run
}: Omit<AgentRun, "taken"> & { control: OwnerControl; prepare: () => Promise<void> }): Promise<FinishReport> {
  let task: string | null = prompt;
  for (;;) {
    await control.released(run.signal);
    await prepare();
    run.signal.throwIfAborted();
    const taken = control.taken();
    if (taken.aborted) continue;
    const said = [control.takeNote(), task].filter(Boolean).join("\n\n");
    if (!said && task !== null && !run.inbox.unread().length && run.inbox.withdrew()) return NOTHING_LEFT;
    const text = said || (run.inbox.unread().length ? "" : "Continue with the work.");
    const { report, started } = await runUntilTaken({ ...run, prompt: text, taken });
    if (report) return report;
    if (started) task = null;
  }
}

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

async function runUntilTaken({
  user,
  claudeToken,
  desktop,
  repository,
  secrets,
  prompt,
  chosen,
  instructions,
  taken,
  signal,
  session,
  tools,
  planning,
  inbox,
  checkInbox,
  observe,
  applied,
}: AgentRun): Promise<{ report: FinishReport | null; started: boolean }> {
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

  function follow(message: unknown) {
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
    applied(efforts.find((level) => level === answer?.applied?.effort) ?? null, chosen.now.fast);
  }

  let report: FinishReport | null = null;
  session.store.onStored = inbox.stored;
  inbox.heldBy(takeBack);
  const messages = query({
    prompt: input(),
    options: {
      abortController: abort,
      cwd: user.workspace,
      env: agentEnvironment(user, desktop, repository, claudeToken, secrets.file),
      model: models[chosen.now.model].id,
      effort: chosen.now.effort,
      settings: { fastMode: chosen.now.fast },
      includePartialMessages: true,
      sessionStore: session.store,
      sessionStoreFlush: "eager",
      ...(session.sessionId ? { resume: session.sessionId } : {}),
      settingSources: [],
      strictMcpConfig: true,
      systemPrompt: { type: "preset", preset: "claude_code", append: instructions },
      permissionMode: "default",
      mcpServers: toolServers(tools),
      allowedTools: [
        ...ALLOWED_TOOLS.filter((name) => !planning || !EDITING_TOOLS.includes(name)),
        ...allowedNames(tools),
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
      follow(message);
      await session.observe(message);
      observe(message);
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
