import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { Effort, ModelCall } from "@anvil/protocol";
import type { AgentEvent } from "./agent.js";
import type { ModelCallLog } from "./model-calls.js";

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((block) => (block?.type === "text" ? block.text : `[${block?.type}]`)).join("\n")
      : "";

// What a message of the Agent SDK says that the agent did.
export function eventsOf(message: SDKMessage): AgentEvent[] {
  if (!("parent_tool_use_id" in message)) return [];
  const helper = Boolean(message.parent_tool_use_id);
  if (message.type === "stream_event") {
    const { event } = message;
    return !helper && event.type === "content_block_delta" && event.delta.type === "text_delta" ? [{ type: "writing", text: event.delta.text }] : [];
  }
  const events: AgentEvent[] = [];
  if (message.type === "assistant") {
    for (const block of message.message.content) {
      if (block.type === "text" && block.text.trim()) events.push({ helper, type: "wrote", text: block.text });
      if (block.type === "tool_use") events.push({ helper, type: "called", id: block.id, name: block.name, input: block.input as Record<string, unknown> });
    }
  }
  if (message.type === "user" && Array.isArray(message.message.content)) {
    for (const block of message.message.content) {
      if (block.type !== "tool_result") continue;
      events.push({ helper, type: "returned", id: block.tool_use_id, output: textOf(block.content), failed: block.is_error === true });
    }
  }
  return events;
}

type Writing = Omit<ModelCall, "kind" | "totalMs" | "endedAt"> & { began: number };

// How long every call to the model took and how much it read and wrote. Never what was said.
export function callsOf(calls: ModelCallLog) {
  // By the tool call of the agent that writes, because several can write at the same time.
  const writing = new Map<string | null, Writing>();
  let asked = Date.now();
  let set: { effort: Effort | null; fast: boolean } = { effort: null, fast: false };
  // The calls that did not get the fast mode they asked for. Claude Code says why only at the end of the answer.
  let unexplained: number[] = [];

  const explain = (why: string) => {
    for (const at of unexplained) calls.change(at, { fastRefused: why });
    unexplained = [];
  };

  return {
    applied(effort: Effort | null, fast: boolean) {
      set = { effort, fast };
      unexplained = [];
    },
    observe(message: SDKMessage) {
      if (message.type === "user") asked = Date.now();
      if (message.type === "result") {
        const why = message.fast_mode_disabled_reason ?? (message.fast_mode_state === "cooldown" ? "cooldown" : null);
        if (why) explain(why);
      }
      if (message.type === "system" && message.subtype === "compact_boundary") {
        const { pre_tokens: inputTokens, duration_ms } = message.compact_metadata;
        calls.add({ kind: "compaction", inputTokens, totalMs: Math.round(duration_ms ?? 0) });
      }
      if (message.type === "system" && message.subtype === "api_retry") {
        const waitMs = Math.round(message.retry_delay_ms);
        calls.add({ kind: "retry", waitMs, totalMs: waitMs });
      }
      if (message.type !== "stream_event") return;

      const { event, parent_tool_use_id: writer, ttft_ms } = message;
      if (event.type === "message_start") {
        const { model, usage } = event.message;
        const cachedTokens = usage.cache_read_input_tokens ?? 0;
        const cacheWriteTokens = usage.cache_creation_input_tokens ?? 0;
        const fast = usage.speed === "fast";
        // A helper of the agent can have another effort, and nobody says which.
        const own = writer === null;
        writing.set(writer, {
          model,
          cachedTokens,
          cacheWriteTokens,
          cacheWrite1hTokens: usage.cache_creation?.ephemeral_1h_input_tokens ?? 0,
          inputTokens: usage.input_tokens + cacheWriteTokens + cachedTokens,
          effort: own ? set.effort : null,
          fast,
          fastRefused: own && set.fast && !fast ? (usage.speed ? "unknown" : "not_said") : null,
          outputTokens: 0,
          thinkingTokens: 0,
          waitMs: Math.round(ttft_ms ?? Date.now() - asked),
          began: Date.now(),
        });
      }
      const current = writing.get(writer);
      if (!current) return;
      if (event.type === "message_delta") {
        current.outputTokens = event.usage.output_tokens;
        current.thinkingTokens = event.usage.output_tokens_details?.thinking_tokens ?? 0;
      }
      if (event.type === "message_stop") {
        const { began, ...call } = current;
        writing.delete(writer);
        asked = Date.now();
        const at = calls.add({ kind: "call", ...call, totalMs: call.waitMs + asked - began });
        if (call.fastRefused) unexplained.push(at);
      }
    },
  };
}
