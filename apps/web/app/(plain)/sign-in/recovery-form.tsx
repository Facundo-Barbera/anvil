"use client";

import { useActionState } from "react";
import { Field } from "@/app/field";
import { Icon } from "@/app/icons";
import { Notice } from "@/app/notice";
import { recover, type RecoveryState } from "./actions";

const start: RecoveryState = { step: "email", email: "" };

export function RecoveryForm() {
  const [state, action, pending] = useActionState(recover, start);

  return (
    <form action={action} className="stack panel recovery">
      <h2>First time, or lost your passkey?</h2>
      {state.step === "email" ? (
        <>
          <p className="soft">Get a one-time code by email, then set up a passkey.</p>
          <Field label="Email" need="required">
            <input name="email" type="email" autoComplete="email" required />
          </Field>
          <button type="submit" disabled={pending}>
            <Icon name="mail" />
            {pending ? "Sending" : "Email me a code"}
          </button>
        </>
      ) : (
        <>
          {!state.error && (
            <Notice kind="info">
              If {state.email} is allowed here, a code is on its way. The limit is 3 codes an hour.
            </Notice>
          )}
          <Field label="Code" need="required" hint="The digits from the email">
            <input
              key="code"
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9 ]{6,12}"
              title="The digits from the email"
              required
            />
          </Field>
          <button type="submit" disabled={pending}>
            <Icon name="check" />
            {pending ? "Checking" : "Continue"}
          </button>
          <button type="submit" name="intent" value="restart" formNoValidate disabled={pending}>
            <Icon name="retry" />
            Start again
          </button>
        </>
      )}
      {state.error && <Notice kind="error">{state.error}</Notice>}
    </form>
  );
}
