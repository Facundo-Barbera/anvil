import "server-only";
import type { ModelCalls } from "@anvil/protocol";
import { adminClient } from "@/lib/supabase/admin";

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
  const rows = calls.map((call, index) => ({
    thread_id: threadId,
    state_version: stateVersion,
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
    output_tokens: call.outputTokens,
    thinking_tokens: call.thinkingTokens,
    wait_ms: call.waitMs,
    total_ms: call.totalMs,
    ended_at: call.endedAt,
    cost_usd: call.costUsd ?? null,
  }));
  const { error } = await adminClient().from("model_calls").upsert(rows);
  if (error) console.error(`The model calls were not saved: ${error.code}`);
}
