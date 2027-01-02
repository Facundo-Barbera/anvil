import { Button } from "@anvil/ui/components/ui/button";
import { EmptyState } from "@anvil/ui/empty-state";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto max-w-160 px-4 pt-[14dvh]">
      <EmptyState title="Page not found" description="This page or thread does not exist.">
        <Button variant="secondary" render={<Link href="/" />}>
          <ArrowLeft aria-hidden />
          Back to threads
        </Button>
      </EmptyState>
    </main>
  );
}
