import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ModelCall, ModelCalls } from "@anvil/protocol";

const AT_ONCE = 200;

type Writing = Pick<ModelCall, "model" | "inputTokens" | "cachedTokens" | "waitMs"> & { began: number };

// How long every call to the model took and how much it read and wrote. Never what was said.
export function modelCalls() {
  const calls: ModelCall[] = [];
  // By the tool call of the agent that writes, because several can write at the same time.
  const writing = new Map<string | null, Writing & Pick<ModelCall, "outputTokens" | "thinkingTokens">>();
  let stored = 0;
  let asked = Date.now();

  const add = (call: Partial<ModelCall> & Pick<ModelCall, "kind">) =>
    calls.push({
      model: null,
      inputTokens: 0,
      cachedTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      waitMs: 0,
      totalMs: 0,
      endedAt: new Date().toISOString(),
      ...call,
    });

  return {
    observe(message: SDKMessage) {
      if (message.type === "user") asked = Date.now();
      if (message.type === "system" && message.subtype === "compact_boundary") {
        const { pre_tokens: inputTokens, duration_ms } = message.compact_metadata;
        add({ kind: "compaction", inputTokens, totalMs: Math.round(duration_ms ?? 0) });
      }
      if (message.type === "system" && message.subtype === "api_retry") {
        const waitMs = Math.round(message.retry_delay_ms);
        add({ kind: "retry", waitMs, totalMs: waitMs });
      }
      if (message.type !== "stream_event") return;

      const { event, parent_tool_use_id: writer, ttft_ms } = message;
      if (event.type === "message_start") {
        const { model, usage } = event.message;
        const cachedTokens = usage.cache_read_input_tokens ?? 0;
        writing.set(writer, {
          model,
          cachedTokens,
          inputTokens: usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + cachedTokens,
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
        add({ kind: "call", ...call, totalMs: call.waitMs + asked - began });
      }
    },
    unsent: (): ModelCalls => ({ from: stored, calls: calls.slice(stored, stored + AT_ONCE) }),
    sent(told: ModelCalls) {
      stored = told.from + told.calls.length;
    },
  };
}
