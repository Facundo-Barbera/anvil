import type { ModelCall, ModelCalls } from "@anvil/protocol";

const AT_ONCE = 200;

// The calls to the model of a turn, until anvil has them.
export function modelCalls() {
  const calls: ModelCall[] = [];
  let stored = 0;

  return {
    // Returns its place, for what is only known later.
    add: (call: Partial<ModelCall> & Pick<ModelCall, "kind">) =>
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
      }) - 1,
    change(at: number, known: Partial<ModelCall>) {
      calls[at] = { ...calls[at]!, ...known };
      // It was told without this, so it is told again.
      stored = Math.min(stored, at);
    },
    unsent: (): ModelCalls => ({ from: stored, calls: calls.slice(stored, stored + AT_ONCE) }),
    sent(told: ModelCalls) {
      // One that changed while it was on its way is not told yet.
      while (stored < told.from + told.calls.length && calls[stored] === told.calls[stored - told.from]) stored += 1;
    },
  };
}

export type ModelCallLog = Pick<ReturnType<typeof modelCalls>, "add" | "change">;
