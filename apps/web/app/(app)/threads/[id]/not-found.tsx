import { Button } from "@anvil/ui/button";
import { EmptyState } from "@anvil/ui/empty-state";
import { MessagesSquare } from "lucide-react";
import Link from "next/link";

export default function ThreadNotFound() {
  return (
    <EmptyState title="There is no thread here" description="It may have been removed, or the link is incomplete.">
      <Button asChild>
        <Link href="/threads">
          <MessagesSquare aria-hidden />
          See all threads
        </Link>
      </Button>
    </EmptyState>
  );
}
