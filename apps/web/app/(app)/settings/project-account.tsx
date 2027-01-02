"use client";

import { Choice } from "@anvil/ui/choice";
import { Notice } from "@anvil/ui/notice";
import { useState } from "react";
import { agentNames, type Agent } from "@anvil/protocol";
import { accountOf } from "@anvil/server/accounts/account-of";
import type { Account } from "@anvil/server/accounts/accounts";
import { accountOptions } from "../account-choice";
import { chooseAccountOf } from "./actions";

export function ProjectAccount({ id, name, agent, accounts }: { id: string; name: string; agent: Agent; accounts: Account[] }) {
  const saved = accountOf(accounts, agent, name);
  const [chosen, setChosen] = useState<string>();
  const [error, setError] = useState<string>();

  async function choose(next: string) {
    setChosen(next);
    setError(undefined);
    // The default one is not stored, so that the project goes on following it.
    const isDefault = accounts.find((account) => account.id === next)?.is_default;
    const result = await chooseAccountOf(id, agent, isDefault ? null : next).catch(() => ({ error: "anvil could not be reached. Try again." }));
    setChosen(undefined);
    setError(result.error);
  }

  if (accounts.length < 2) return saved?.name ?? "None, with the free models";
  return (
    <div className="grid justify-items-start gap-2">
      <Choice
        label={`${agentNames[agent]} account of ${name}`}
        value={chosen ?? saved?.id}
        onChange={(next) => void choose(next)}
        options={accountOptions(accounts)}
        className="max-w-full bg-muted text-foreground"
      />
      {error && <Notice kind="error" title={error} />}
    </div>
  );
}
