"use client";

import { Choice } from "@anvil/ui/choice";
import { Field } from "@anvil/ui/field";
import { Notice } from "@anvil/ui/notice";
import { useState } from "react";
import { settleAfter } from "./actions";

const NEVER = "never";
const options = [
  ...[1, 2, 3, 7, 14, 30].map((days) => ({ value: String(days), label: days === 1 ? "After 1 day" : `After ${days} days` })),
  { value: NEVER, label: "Never" },
];

export function SettleAfter({ saved }: { saved: number | null }) {
  const [days, setDays] = useState(String(saved ?? NEVER));
  const [error, setError] = useState<string>();

  async function choose(next: string) {
    setDays(next);
    setError(undefined);
    const result = await settleAfter(next === NEVER ? null : Number(next)).catch(() => ({ error: "anvil could not be reached. Try again." }));
    if (!result.error) return;
    setError(result.error);
    setDays(days);
  }

  return (
    <div className="grid justify-items-start gap-2">
      <Field label="Settle without activity">
        <Choice label="Settle without activity" name="days" value={days} onChange={(next) => void choose(next)} options={options} />
      </Field>
      {error && <Notice kind="error" title={error} />}
    </div>
  );
}
