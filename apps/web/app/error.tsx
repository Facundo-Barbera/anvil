"use client";

import { Button } from "@anvil/ui/button";
import { EmptyState } from "@anvil/ui/empty-state";
import { RotateCcw } from "lucide-react";

export default function ErrorPage({ retry }: { retry: () => void }) {
  return (
    <main className="mx-auto max-w-160 px-4 pt-[14dvh]" role="alert">
      <EmptyState title="This page could not be loaded" description="Something went wrong in anvil. Your threads keep running.">
        <Button variant="primary" onClick={retry}>
          <RotateCcw aria-hidden />
          Try again
        </Button>
      </EmptyState>
    </main>
  );
}
