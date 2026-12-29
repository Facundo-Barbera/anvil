import { spawn } from "node:child_process";
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { ThreadSession } from "../contracts/pr9.js";
import { agentEnvironment, type AgentUser } from "./environment.js";
import type { FinishReport, Model } from "@anvil/protocol";
import { allowedNames, toolServers, type WorkerTool } from "./tools.js";

type AgentRun = {
  user: AgentUser;
  claudeToken: string;
  desktop: boolean;
  prompt: string;
  model: Model;
  abort: AbortController;
  session: ThreadSession | null;
  tools: WorkerTool[];
  planning: boolean;
};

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
  user,
  claudeToken,
  desktop,
  prompt,
  model,
  abort,
  session,
  tools,
  planning,
}: AgentRun): Promise<FinishReport> {
  let rejectedUntil: number | undefined;
  let rejected = false;

  const messages = query({
    prompt,
    options: {
      abortController: abort,
      cwd: user.workspace,
      env: agentEnvironment(user, desktop, claudeToken),
      model,
      ...(session ? { sessionStore: session.store } : {}),
      ...(session?.sessionId ? { resume: session.sessionId } : {}),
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
        session?.beforeStart(env);
        return spawn(command, args, {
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

  let report: FinishReport | null = null;
  try {
    for await (const message of messages) {
      await session?.observe(message);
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
    if (!report || abort.signal.aborted) throw error;
  }

  if (!report) throw new Error("The agent stopped without a result");
  return report;
}
