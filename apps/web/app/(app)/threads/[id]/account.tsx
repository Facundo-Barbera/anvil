"use client";

import { Notice } from "@anvil/ui/notice";
import { useState } from "react";
import type { ThreadDetail } from "@/lib/delegation/sources";
import { errand } from "../../ask";
import { AccountBadge, AccountChoice } from "../../account-choice";
import { useThreads } from "../../thread-store";
import type { ThreadView } from "./load";

type Props = { thread: ThreadDetail; accounts: ThreadView["accounts"] };

// Which account the next turn uses. A thread that waits for its account starts at once with another one.
export function ChooseAccount({ thread: { id, claude, choice }, accounts }: Props) {
  const { act } = useThreads();
  const [chosen, setChosen] = useState<string>();
  const [error, setError] = useState<string>();

  async function choose(account: string) {
    setChosen(account);
    const result = await act(id, {}, errand(id, { action: "account", account }));
    setChosen(undefined);
    setError(result.error);
  }

  return (
    <>
      <AccountChoice agent={choice.agent} accounts={accounts.accounts} value={chosen ?? claude?.id} onChange={(account) => void choose(account)} className="max-w-full bg-muted text-foreground" />
      {error && <Notice kind="error" title={error} />}
    </>
  );
}

const count = (amount: number, one: string) => `${amount.toLocaleString("en-GB")} ${one}${amount === 1 ? "" : "s"}`;

export function AccountFacts({ thread, accounts }: Props) {
  const { claude, state, choice } = thread;
  if (!claude) return choice.agent === "opencode" ? <span>None, with the free models</span> : null;
  const { used } = claude;
  const others = used.some(({ id }) => id !== claude.id);
  return (
    <div className="grid justify-items-start gap-1.5">
      {accounts.accounts.filter(({ agent }) => agent === choice.agent).length > 1 && state !== "canceled" ? <ChooseAccount thread={thread} accounts={accounts} /> : <span>{claude.name}</span>}
      {claude.state !== "connected" && <AccountBadge account={claude} />}
      {/* Which one did what matters as soon as there is more than one. */}
      {others &&
        used.map(({ id, name, turns, calls, input_tokens, output_tokens }) => (
          <span key={id} className="text-muted-foreground">
            {name}: {count(turns, "turn")}, {count(calls, "call")}, {count(input_tokens, "token")} read, {count(output_tokens, "token")} written
          </span>
        ))}
    </div>
  );
}
