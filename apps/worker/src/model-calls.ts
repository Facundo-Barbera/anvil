import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { Effort, ModelCall, ModelCalls } from "@anvil/protocol";

const AT_ONCE = 200;

type Writing = Omit<ModelCall, "kind" | "totalMs" | "endedAt"> & { began: number };

// How long every call to the model took and how much it read and wrote. Never what was said.
export function modelCalls() {
  const calls: ModelCall[] = [];
  // By the tool call of the agent that writes, because several can write at the same time.
  const writing = new Map<string | null, Writing>();
  let stored = 0;
  let asked = Date.now();
  let set: { effort: Effort | null; fast: boolean } = { effort: null, fast: false };
  // The calls that did not get the fast mode they asked for. Claude Code says why only at the end of the answer.
  let unexplained: ModelCall[] = [];

  const explain = (why: string) => {
    for (const call of unexplained) {
      const at = calls.indexOf(call);
      calls[at] = { ...call, fastRefused: why };
      // It was told without the reason, so it is told again.
      stored = Math.min(stored, at);
    }
    unexplained = [];
  };

  const add = (call: Partial<ModelCall> & Pick<ModelCall, "kind">) =>
    calls.push({
      model: null,
      inputTokens: 0,
      cachedTokens: 0,
      cacheWriteTokens: 0,
      cacheWrite1hTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      waitMs: 0,
      totalMs: 0,
      endedAt: new Date().toISOString(),
      ...call,
    });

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
        add({ kind: "call", ...call, totalMs: call.waitMs + asked - began });
        if (call.fastRefused) unexplained.push(calls.at(-1)!);
      }
    },
    unsent: (): ModelCalls => ({ from: stored, calls: calls.slice(stored, stored + AT_ONCE) }),
    sent(told: ModelCalls) {
      // One that changed while it was on its way is not told yet.
      while (stored < told.from + told.calls.length && calls[stored] === told.calls[stored - told.from]) stored += 1;
    },
  };
}
