import { spawn } from "node:child_process";
import { query, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { OwnerControl } from "./control.js";
import { agentEnvironment, type AgentUser } from "./environment.js";
import type { FinishReport, Model } from "@anvil/protocol";
import { FIRST_TO_END } from "./isolated.js";
import type { ThreadSession } from "./session.js";
import { allowedNames, toolServers, type WorkerTool } from "./tools.js";

type AgentRun = {
  user: AgentUser;
  claudeToken: string;
  desktop: boolean;
  prompt: string;
  model: Model;
  taken: AbortSignal;
  signal: AbortSignal;
  session: ThreadSession;
  tools: WorkerTool[];
  planning: boolean;
  observe(message: SDKMessage): void;
};

const MODELS: Record<Model, string> = { sonnet: "claude-sonnet-5-6", opus: "claude-opus-5-6" };
const INTERRUPT_LIMIT = 5_000;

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
    const text = [control.takeNote(), task].filter(Boolean).join("\n\n");
    const { report, started } = await runUntilTaken({ ...run, prompt: text, taken });
    if (report) return report;
    if (started) task = null;
  }
}

async function runUntilTaken({
  user,
  claudeToken,
  desktop,
  prompt,
  model,
  taken,
  signal,
  session,
  tools,
  planning,
  observe,
}: AgentRun): Promise<{ report: FinishReport | null; started: boolean }> {
  const abort = new AbortController();
  const stop = () => abort.abort();
  let started = false;
  let rejectedUntil: number | undefined;
  let rejected = false;

  const messages = query({
    prompt,
    options: {
      abortController: abort,
      cwd: user.workspace,
      env: agentEnvironment(user, desktop, claudeToken),
      model: MODELS[model],
      includePartialMessages: true,
      sessionStore: session.store,
      ...(session.sessionId ? { resume: session.sessionId } : {}),
      settingSources: [],
      strictMcpConfig: true,
      systemPrompt: { type: "preset", preset: "claude_code" },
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

  let limit: NodeJS.Timeout | undefined;
  const interrupt = () => {
    limit = setTimeout(stop, INTERRUPT_LIMIT);
    messages.interrupt().catch(stop);
  };
  signal.addEventListener("abort", stop);
  taken.addEventListener("abort", interrupt);

  let report: FinishReport | null = null;
  try {
    for await (const message of messages) {
      await session.observe(message);
      observe(message);
      if (message.type === "assistant") started = true;
      if (message.type === "rate_limit_event") {
        rejected = message.rate_limit_info.status === "rejected";
        rejectedUntil = message.rate_limit_info.resetsAt;
      }
      if (message.type !== "result" || report) continue;

      if (message.subtype === "success" && !message.is_error && message.result.trim()) {
        report = { outcome: "done", response: message.result };
        continue;
      }

      const limited = rejected || ("api_error_status" in message && message.api_error_status === 429);
      const detail = message.subtype === "success" ? message.result : message.errors.join("; ");
      report = {
        outcome: "failed",
        failure: {
          code: limited ? "rate_limited" : "agent_error",
          message: detail || "The agent ended without a response",
          ...(limited && rejectedUntil ? { resetsAt: new Date(rejectedUntil * 1000).toISOString() } : {}),
        },
      };
    }
  } catch (error) {
    if (signal.aborted || (!report && !taken.aborted)) throw error;
  } finally {
    clearTimeout(limit);
    signal.removeEventListener("abort", stop);
    taken.removeEventListener("abort", interrupt);
  }

  if (taken.aborted && report?.outcome !== "done") return { report: null, started };
  if (!report) throw new Error("The agent stopped without a result");
  return { report, started };
}
