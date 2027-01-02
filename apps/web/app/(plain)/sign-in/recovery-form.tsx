"use client";

import { Button } from "@anvil/ui/components/ui/button";
import { Card } from "@anvil/ui/card";
import { Input } from "@anvil/ui/components/ui/input";
import { Field } from "@anvil/ui/field";
import { Notice } from "@anvil/ui/notice";
import { CircleCheck, Mail, RotateCcw } from "lucide-react";
import { useActionState } from "react";
import { recover, type RecoveryState } from "./actions";

const start: RecoveryState = { step: "email", email: "" };

export function RecoveryForm() {
  const [state, action, pending] = useActionState(recover, start);

  return (
    <Card>
      <h2>First time, or lost your passkey?</h2>
      <form action={action} className="grid gap-4">
        {state.step === "email" ? (
          <>
            <p className="text-sm text-muted-foreground">Get a one-time code by email, then set up a passkey.</p>
            <Field label="Email" note="required">
              <Input name="email" type="email" autoComplete="email" required />
            </Field>
            <Button variant="secondary" type="submit" disabled={pending}>
              <Mail aria-hidden />
              {pending ? "Sending" : "Email me a code"}
            </Button>
          </>
        ) : (
          <>
            {!state.error && (
              <Notice kind="info" title={`If ${state.email} is allowed here, a code is on its way`}>
                The limit is 3 codes an hour.
              </Notice>
            )}
            <Field label="Code" note="the digits from the email">
              <Input
                key="code"
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9 ]{6,12}"
                title="The digits from the email"
                required
              />
            </Field>
            <Button variant="secondary" type="submit" disabled={pending}>
              <CircleCheck aria-hidden />
              {pending ? "Checking" : "Continue"}
            </Button>
            <Button variant="secondary" type="submit" name="intent" value="restart" formNoValidate disabled={pending}>
              <RotateCcw aria-hidden />
              Start again
            </Button>
          </>
        )}
        {state.error && <Notice kind="error" title={state.error} />}
      </form>
    </Card>
  );
}
