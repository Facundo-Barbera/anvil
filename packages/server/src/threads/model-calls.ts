import "server-only";
import { rows } from "../database/client";
import { sql } from "../database/sql";
import type { ModelCalls } from "@anvil/protocol";

// The numbers of a thread, as public.thread_pace adds them up.
export type Pace = {
  calls: number;
  total_ms: number;
  wait_ms: number;
  median_ms: number | null;
  p90_ms: number | null;
  input_tokens: number;
  cached_tokens: number;
  output_tokens: number;
  thinking_tokens: number;
  context_tokens: number;
  compactions: number;
  retries: number;
};

// They only measure, so a thread never fails because of them.
export async function saveModelCalls(threadId: string, stateVersion: number, { from, calls }: ModelCalls) {
  if (!calls.length) return;
  const made = calls.map((call, index) => ({
    seq: from + index,
    kind: call.kind,
    model: call.model,
    input_tokens: call.inputTokens,
    cached_tokens: call.cachedTokens,
    cache_write_tokens: call.cacheWriteTokens ?? null,
    cache_write_1h_tokens: call.cacheWrite1hTokens ?? null,
    effort: call.effort ?? null,
    fast: call.fast ?? null,
    fast_refused: call.fastRefused ?? null,
    cost_usd: call.costUsd ?? null,
    output_tokens: call.outputTokens,
    thinking_tokens: call.thinkingTokens,
    wait_ms: call.waitMs,
    total_ms: call.totalMs,
    ended_at: call.endedAt,
  }));
  await rows("Saving the model calls", sql`
    insert into model_calls (thread_id, state_version, seq, kind, model, input_tokens, cached_tokens, cache_write_tokens, cache_write_1h_tokens,
      effort, fast, fast_refused, cost_usd, output_tokens, thinking_tokens, wait_ms, total_ms, ended_at)
    select ${threadId}, ${stateVersion}, c.seq, c.kind, c.model, c.input_tokens, c.cached_tokens, c.cache_write_tokens, c.cache_write_1h_tokens,
      c.effort, c.fast, c.fast_refused, c.cost_usd, c.output_tokens, c.thinking_tokens, c.wait_ms, c.total_ms, c.ended_at
    from jsonb_populate_recordset(null::model_calls, ${JSON.stringify(made)}) c
    on conflict (thread_id, state_version, seq) do update set kind = excluded.kind, model = excluded.model, input_tokens = excluded.input_tokens,
      cached_tokens = excluded.cached_tokens, cache_write_tokens = excluded.cache_write_tokens, cache_write_1h_tokens = excluded.cache_write_1h_tokens,
      effort = excluded.effort, fast = excluded.fast, fast_refused = excluded.fast_refused, cost_usd = excluded.cost_usd, output_tokens = excluded.output_tokens,
      thinking_tokens = excluded.thinking_tokens, wait_ms = excluded.wait_ms, total_ms = excluded.total_ms, ended_at = excluded.ended_at`).catch((error) => console.error("The model calls were not saved", error.message));
}
