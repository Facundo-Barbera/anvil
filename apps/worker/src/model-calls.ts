import type { ModelCall, ModelCalls } from "@anvil/protocol";

const AT_ONCE = 200;

// How long every call to the model took, how much it read and wrote, and what it cost when the agent says so. Never what
// was said.
export function modelCalls() {
  const calls: ModelCall[] = [];
  let stored = 0;

  return {
    add(call: Partial<ModelCall> & Pick<ModelCall, "kind">) {
      const added: ModelCall = {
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
      };
      calls.push(added);
      return added;
    },
    // It was told without this, so it is told again.
    correct(call: ModelCall, change: Partial<ModelCall>) {
      const at = calls.indexOf(call);
      calls[at] = { ...call, ...change };
      stored = Math.min(stored, at);
    },
    unsent: (): ModelCalls => ({ from: stored, calls: calls.slice(stored, stored + AT_ONCE) }),
    sent(told: ModelCalls) {
      // One that changed while it was on its way is not told yet.
      while (stored < told.from + told.calls.length && calls[stored] === told.calls[stored - told.from]) stored += 1;
    },
  };
}

export type ModelCallLog = ReturnType<typeof modelCalls>;
