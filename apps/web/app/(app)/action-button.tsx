"use client";

import { Button } from "@anvil/ui/components/ui/button";
import { Notice } from "@anvil/ui/notice";
import { useState, useTransition, type ReactNode } from "react";
import type { ActionResult } from "./action-dialog";

type Props = { label: string; about?: string; icon: ReactNode; action: () => Promise<ActionResult> };

export function ActionButton({ label, about, icon, action }: Props) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();

  const run = () =>
    start(async () => {
      const result = await action().catch(() => ({ error: "anvil could not be reached. Reload the page to see the current state." }));
      setError(result.error);
    });

  return (
    <>
      <Button variant="secondary" aria-label={about && `${label}: ${about}`} disabled={pending} onClick={run}>
        {icon}
        {label}
      </Button>
      {error && <Notice kind="error" title={error} />}
    </>
  );
}
