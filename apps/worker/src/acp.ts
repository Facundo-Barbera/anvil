import type { ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";

// The Agent Client Protocol: JSON-RPC over the input and output of the agent, one message on each line. Only what anvil uses.
// See https://agentclientprotocol.com

export type ConfigOption = { id: string; currentValue?: unknown; options?: { value: string; name: string }[] };

type Content = { type: "content"; content: { type: string; text?: string } } | { type: "diff"; path: string; oldText?: string | null; newText: string } | { type: "terminal" };

export type ToolUpdate = {
  toolCallId: string;
  name?: string;
  title?: string;
  kind?: string;
  status?: "pending" | "in_progress" | "completed" | "failed";
  rawInput?: unknown;
  content?: Content[] | null;
};

export type SessionUpdate =
  | { sessionUpdate: "agent_message_chunk"; messageId?: string; content: { type: string; text?: string } }
  | ({ sessionUpdate: "tool_call" | "tool_call_update" } & ToolUpdate)
  | { sessionUpdate: "plan"; entries: { content: string; status: string }[] }
  | { sessionUpdate: "usage_update"; cost?: { amount: number; currency: string } | null }
  | { sessionUpdate: "config_option_update"; configOptions: ConfigOption[] }
  | { sessionUpdate: "session_info_update"; _meta?: Record<string, unknown> | null };

export type Initialized = {
  agentCapabilities?: { loadSession?: boolean; sessionCapabilities?: { resume?: object | null } };
  _meta?: { steering?: { supported?: boolean } } | null;
};

export type Opened = { sessionId?: string; configOptions?: ConfigOption[] | null };

export type PromptAnswer = {
  stopReason: "end_turn" | "max_tokens" | "max_turn_requests" | "refusal" | "cancelled";
  usage?: { inputTokens: number; outputTokens: number; thoughtTokens?: number; cachedReadTokens?: number; cachedWriteTokens?: number } | null;
};

type Permission = { options: { optionId: string; kind: string }[] };

// What an agent answers when it refuses something.
export class AcpError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data: { errorName?: string; status?: number; retryAfterMs?: number },
  ) {
    super(message);
  }
}

export const AUTH_REQUIRED = -32000;

type Message = { id?: number; method?: string; params?: unknown; result?: unknown; error?: { code: number; message: string; data?: unknown } };

export function acpConnection(child: ChildProcess, onUpdate: (update: SessionUpdate) => void) {
  const waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  let last = 0;
  let ended: Error | null = null;
  const send = (message: object) => void child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

  const end = (why: string) => {
    ended ??= new Error(why);
    for (const { reject } of waiting.values()) reject(ended);
    waiting.clear();
  };
  let said = "";
  child.stderr!.setEncoding("utf8").on("data", (chunk: string) => (said = (said + chunk).slice(-1_000)));
  child.stdin!.on("error", () => {});
  child.once("error", (error) => end(`The agent did not start: ${error.message}`));
  child.once("close", (code, signal) => end([`The agent ended by itself (${signal ?? `exit code ${code}`})`, said.trim()].filter(Boolean).join(": ")));

  // Nobody is asked for anything here. What an agent must not do is in its own settings.
  function answer({ id, method, params }: Message) {
    if (method !== "session/request_permission") return send({ id, error: { code: -32601, message: "anvil does not have this" } });
    const { options } = params as Permission;
    const allowed = options.find(({ kind }) => kind === "allow_once") ?? options.find(({ kind }) => kind === "allow_always");
    send({ id, result: { outcome: allowed ? { outcome: "selected", optionId: allowed.optionId } : { outcome: "cancelled" } } });
  }

  createInterface({ input: child.stdout! }).on("line", (line) => {
    let message: Message;
    try {
      message = JSON.parse(line) as Message;
    } catch {
      return;
    }
    const { id, method, params, result, error } = message;
    if (method && id !== undefined) return answer(message);
    if (method === "session/update") return onUpdate((params as { update: SessionUpdate }).update);
    const asked = id === undefined ? undefined : waiting.get(id);
    if (!asked) return;
    waiting.delete(id!);
    if (error) asked.reject(new AcpError(error.code, error.message, (error.data ?? {}) as AcpError["data"]));
    else asked.resolve(result);
  });

  return {
    request<Answer>(method: string, params: object) {
      if (ended) return Promise.reject(ended);
      return new Promise<Answer>((resolve, reject) => {
        last += 1;
        waiting.set(last, { resolve: resolve as (value: unknown) => void, reject });
        send({ id: last, method, params });
      });
    },
    notify: (method: string, params: object) => send({ method, params }),
  };
}

