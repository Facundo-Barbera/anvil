"use client";

import { Notice } from "@anvil/ui/notice";
import { SwitchField } from "@anvil/ui/switch-field";
import { useState, useTransition } from "react";
import { switchServers } from "./actions";

export function ServerSwitch({ on }: { on: boolean }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const change = (next: boolean) =>
    start(async () => {
      const result = await switchServers(next).catch(() => ({ error: "anvil could not be reached. Reload the page to see the current state." }));
      setError(result.error);
    });
  return (
    <div className="grid justify-items-start gap-2">
      <SwitchField checked={on} onCheckedChange={change} disabled={pending}>
        Dev servers on Fargate: {on ? "On" : "Off"}
      </SwitchField>
      {error && <Notice kind="error" title={error} />}
    </div>
  );
}
