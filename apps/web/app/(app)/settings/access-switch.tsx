"use client";

import { Notice } from "@anvil/ui/notice";
import { SwitchField } from "@anvil/ui/switch-field";
import { KeyRound } from "lucide-react";
import { useState, useTransition, type ReactNode } from "react";
import { ActionDialog, type ActionResult } from "../action-dialog";

type Props = {
  on: boolean;
  // What the switch says beside it, which is the state.
  state: ReactNode;
  about: string;
  title: string;
  description: string;
  turnOn: (form: FormData) => Promise<ActionResult>;
  turnOff: () => Promise<ActionResult>;
  children?: ReactNode;
};

// Turning it on asks for the passkey. Turning it off works at once.
export function AccessSwitch({ on, state, about, title, description, turnOn, turnOff, children }: Props) {
  const [asking, setAsking] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();

  function change(next: boolean) {
    setError(undefined);
    if (next) return setAsking(true);
    start(async () => {
      const result = await turnOff().catch(() => ({ error: "anvil could not be reached. Reload the page to see the current state." }));
      setError(result.error);
    });
  }

  return (
    <div className="grid justify-items-start gap-2">
      <SwitchField checked={on} onCheckedChange={change} disabled={pending}>
        {state}
        <span className="sr-only"> for {about}</span>
      </SwitchField>
      <ActionDialog
        trigger="Turn on"
        open={asking}
        onOpenChange={setAsking}
        icon={<KeyRound aria-hidden />}
        title={title}
        description={description}
        passkey
        action={turnOn}
      >
        {children}
      </ActionDialog>
      {error && <Notice kind="error" title={error} />}
    </div>
  );
}
