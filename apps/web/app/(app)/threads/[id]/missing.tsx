import { Button } from "@anvil/ui/components/ui/button";
import { EmptyState } from "@anvil/ui/empty-state";
import { MessagesSquare } from "lucide-react";
import Link from "next/link";

export function MissingThread() {
  return (
    <EmptyState title="There is no thread here" description="It may have been removed, or the link is incomplete.">
      <Button variant="secondary" render={<Link href="/threads" />}>
        <MessagesSquare aria-hidden />
        See all threads
      </Button>
    </EmptyState>
  );
}
