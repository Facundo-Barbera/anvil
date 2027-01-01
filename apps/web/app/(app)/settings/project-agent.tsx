"use client";

import type { Agent, AgentModel } from "@anvil/protocol";
import { Notice } from "@anvil/ui/notice";
import { useState } from "react";
import { AgentChoice, OpenCodeModel } from "../agent-choice";
import { chooseAgentOf } from "./actions";

const className = "max-w-full bg-tint text-foreground";

// What was chosen shows at once, and goes back when it was not stored.
function useChosen<Value>(saved: Value, store: (value: Value) => Promise<{ error?: string }>) {
  const [chosen, setChosen] = useState<{ value: Value }>();
  const [error, setError] = useState<string>();

  async function choose(value: Value) {
    setChosen({ value });
    setError(undefined);
    const result = await store(value).catch(() => ({ error: "anvil could not be reached. Try again." }));
    setChosen(undefined);
    setError(result.error);
  }

  return { value: chosen ? chosen.value : saved, choose: (value: Value) => void choose(value), problem: error && <Notice kind="error" title={error} /> };
}

export function ProjectAgent({ id, name, saved }: { id: string; name: string; saved: Agent }) {
  const { value, choose, problem } = useChosen(saved, (agent) => chooseAgentOf(id, agent, null));
  return (
    <div className="grid justify-items-start gap-2">
      <AgentChoice label={`Agent of ${name}`} value={value} onChange={choose} className={className} />
      {problem}
    </div>
  );
}

export function ProjectAgentModel({ id, name, saved, models }: { id: string; name: string; saved: string | null; models: AgentModel[] }) {
  const { value, choose, problem } = useChosen(saved, (model) => chooseAgentOf(id, "opencode", model));
  return (
    <div className="grid justify-items-start gap-2">
      {/* Here the project itself is changed, so it can always go back to the default. */}
      <OpenCodeModel label={`Model of ${name}`} saved={null} models={models} value={value} onChange={choose} className={className} />
      {problem}
    </div>
  );
}
