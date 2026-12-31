"use client";

import { QuoteButton } from "@anvil/ui/quote";
import { quoteInto, reviewOf, writeNextIn } from "../drafts";
import { useGoing } from "../going";

type Props = { threadId: string; waiting: boolean; latest: number };

// A plan that has its decision is talked about in its thread. While one waits, its thread takes no messages, so a quote
// of an earlier version goes into the review of the latest.
export function PlanQuotes({ threadId, waiting, latest }: Props) {
  const { go } = useGoing();
  const place = waiting ? reviewOf(threadId, latest) : threadId;
  return (
    <QuoteButton
      onQuote={(text) => {
        quoteInto(place, text);
        writeNextIn(place);
        go(waiting ? `/plans/${threadId}` : `/threads/${threadId}`);
      }}
    />
  );
}
