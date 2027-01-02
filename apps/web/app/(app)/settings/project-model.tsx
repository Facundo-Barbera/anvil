"use client";

import type { AgentModel, ModelChoice as Chosen } from "@anvil/protocol";
import { Notice } from "@anvil/ui/notice";
import { useRef, useState } from "react";
import { ModelChoice } from "../model-choice";
import { chooseModelOf } from "./actions";

export function ProjectModel({ id, name, saved, noCredits, offered }: { id: string; name: string; saved: Chosen; noCredits?: boolean; offered: AgentModel[] }) {
  const [chosen, setChosen] = useState<Chosen>();
  const [error, setError] = useState<string>();
  const last = useRef(0);

  // The menu stays open, so the next choice can come before the last one is stored.
  async function choose(next: Chosen) {
    const turn = ++last.current;
    setChosen(next);
    setError(undefined);
    const result = await chooseModelOf(id, next).catch(() => ({ error: "anvil could not be reached. Try again." }));
    // What was saved before can still show for a moment after this, and the next choice would build on it.
    if (turn !== last.current || !result.error) return;
    setChosen(undefined);
    setError(result.error);
  }

  return (
    <div className="grid justify-items-start gap-2">
      <ModelChoice label={`Agent and model of ${name}`} value={chosen ?? saved} onChange={(next) => void choose(next)} noCredits={noCredits} offered={offered} anyAgent className="max-w-full bg-muted text-foreground" />
      {error && <Notice kind="error" title={error} />}
    </div>
  );
}
