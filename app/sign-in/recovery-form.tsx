"use client";

import { useActionState } from "react";
import { Icon } from "../icons";
import { Notice } from "../notice";
import { recover, type RecoveryState } from "./actions";

const start: RecoveryState = { step: "email", email: "" };

export function RecoveryForm() {
  const [state, action, pending] = useActionState(recover, start);

  return (
    <form action={action} className="stack recovery">
      <h2>First time, or lost your passkey?</h2>
      {state.step === "email" ? (
        <>
          <p className="soft">Get a one-time code by email, then set up a passkey.</p>
          <label>
            Email
            <input name="email" type="email" autoComplete="email" required />
          </label>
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
          <label>
            Code
            <input
              key="code"
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9 ]{6,12}"
              title="The digits from the email"
              required
            />
          </label>
          <button type="submit" disabled={pending}>
            <Icon name="check" />
            {pending ? "Checking" : "Continue"}
          </button>
          <button type="submit" name="intent" value="restart" formNoValidate disabled={pending}>
            Start again
          </button>
        </>
      )}
      {state.error && <Notice kind="error">{state.error}</Notice>}
    </form>
  );
}
