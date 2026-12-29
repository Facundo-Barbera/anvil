"use client";

import { useState, type FormEvent } from "react";
import { Field } from "@/app/field";
import { Icon } from "@/app/icons";
import { Notice } from "@/app/notice";
import type { Named } from "@/lib/contracts/pr7";
import { passkeyError } from "@/lib/passkey-error";
import { browserClient } from "@/lib/supabase/browser";
import { grantWriteAccess } from "./write-actions";

export function GrantWriteForm({ bot, project }: { bot: Named; project: Named }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const day = String(new FormData(event.currentTarget).get("until"));
    setPending(true);
    setError(null);
    try {
      const check = await browserClient().auth.signInWithPasskey();
      const result = check.error
        ? { error: passkeyError(check.error) }
        : await grantWriteAccess({
            botId: bot.id,
            projectId: project.id,
            expiresAt: day ? new Date(`${day}T23:59:59.999`).toISOString() : null,
          });
      setError(result.error ?? null);
    } catch {
      setError("anvil could not be reached. Reload the page to see the current state.");
    }
    setPending(false);
  }

  return (
    <details>
      <summary aria-label={`Turn on write access for ${bot.name} on ${project.name}`}>
        <Icon name="open" />
        Turn on
      </summary>
      <form onSubmit={submit} className="stack">
        <Field label="Last day" need="optional">
          <input name="until" type="date" />
        </Field>
        <button type="submit" className="primary" disabled={pending}>
          <Icon name="key" />
          {pending ? "Waiting" : "Confirm with passkey"}
        </button>
        {error && <Notice kind="error">{error}</Notice>}
      </form>
    </details>
  );
}
