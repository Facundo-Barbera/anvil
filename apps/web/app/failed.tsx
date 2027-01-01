"use client";

import { Button } from "@anvil/ui/button";
import { EmptyState } from "@anvil/ui/empty-state";
import { RotateCcw } from "lucide-react";
import { useTransition } from "react";

// What takes the place of a page that failed. Next gives it the error too, which is for the log of the server and not for a person.
export function Failed({ retry }: { retry: () => void }) {
  // A database that is slow to fail takes seconds, and a button that says nothing meanwhile looks broken.
  const [trying, startTrying] = useTransition();
  return (
    <div role="alert">
      <EmptyState
        title="This page could not be loaded"
        description="anvil did not get what this page needs. Its database may not be answering right now. Nothing is lost, and your threads keep running."
      >
        <Button variant="primary" disabled={trying} onClick={() => startTrying(retry)}>
          <RotateCcw aria-hidden />
          {trying ? "Trying again" : "Try again"}
        </Button>
      </EmptyState>
    </div>
  );
}
