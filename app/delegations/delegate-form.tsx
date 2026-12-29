"use client";

import { useState, type FormEvent } from "react";
import { Field } from "@/app/field";
import { Icon } from "@/app/icons";
import { Notice } from "@/app/notice";
import type { Named } from "@/lib/contracts/pr7";
import { passkeyError } from "@/lib/passkey-error";
import { browserClient } from "@/lib/supabase/browser";
import { delegate, type DelegateResult } from "./actions";

export function DelegateForm({ bots, projects }: { bots: Named[]; projects: Named[] }) {
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<DelegateResult>({});

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const day = String(form.get("until"));
    setPending(true);
    setResult({});
    try {
      const { error } = await browserClient().auth.signInWithPasskey();
      setResult(
        error
          ? { error: passkeyError(error) }
          : await delegate({
              botId: String(form.get("bot")),
              projectId: String(form.get("project")),
              expiresAt: day ? new Date(`${day}T23:59:59.999`).toISOString() : null,
            }),
      );
    } catch {
      setResult({ error: "anvil could not be reached. Try again." });
    }
    setPending(false);
  }

  return (
    <form onSubmit={submit} className="stack panel">
      <Field label="Bot" need="required">
        <select name="bot" required defaultValue="">
          <option value="" disabled>
            Choose a bot
          </option>
          {bots.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Project" need="required">
        <select name="project" required defaultValue="">
          <option value="" disabled>
            Choose a project
          </option>
          {projects.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Last day" need="optional">
        <input name="until" type="date" />
      </Field>
      <button type="submit" className="primary" disabled={pending}>
        <Icon name="key" />
        {pending ? "Waiting" : "Confirm with passkey"}
      </button>
      {result.done && <Notice kind="success">{result.done}</Notice>}
      {result.error && <Notice kind="error">{result.error}</Notice>}
    </form>
  );
}
