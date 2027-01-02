"use client";

import { Button } from "@anvil/ui/components/ui/button";
import { Notice } from "@anvil/ui/notice";
import { RotateCcw } from "lucide-react";

export function Stale({ empty, onRetry }: { empty: boolean; onRetry: () => void }) {
  return (
    <Notice kind="error" title={empty ? "This could not be loaded" : "This could not be brought up to date"}>
      <p>{empty ? "anvil did not answer. It is asked again every few seconds." : "What you see is from the last time it worked."}</p>
      <Button variant="secondary" onClick={onRetry}>
        <RotateCcw aria-hidden />
        Try again
      </Button>
    </Notice>
  );
}
