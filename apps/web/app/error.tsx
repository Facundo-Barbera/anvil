"use client";

import { Button } from "@anvil/ui/button";
import { Notice } from "@anvil/ui/notice";
import { RotateCcw } from "lucide-react";

export default function ErrorPage({ retry }: { retry: () => void }) {
  return (
    <main className="mx-auto grid max-w-160 gap-4 p-4 md:p-6">
      <h1 className="text-lg">Something went wrong</h1>
      <Notice kind="error" title="This page could not be loaded">
        <Button onClick={retry}>
          <RotateCcw aria-hidden />
          Try again
        </Button>
      </Notice>
    </main>
  );
}
