"use client";

import { Check, ChevronDown } from "lucide-react";
import { useState } from "react";
import type { Item } from "./items";

const FEW = 5;

// What ended well is the least urgent news: the newest of it is there, and one line counts the rest until somebody asks.
// Everything else is always there, however much of it there is.
export function useFew(items: Item[]) {
  const [all, setAll] = useState(false);
  const done = items.filter(({ tone }) => tone === "done");
  const hidden = done.length - FEW;
  // One more line is not worth a line that says so.
  if (hidden < 2) return { shown: items, more: null };
  const kept = new Set(done.slice(0, FEW));
  return {
    shown: all ? items : items.filter((item) => item.tone !== "done" || kept.has(item)),
    more: (
      <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className="flex min-h-9 w-full items-center gap-2 rounded-md px-3 text-left text-xs text-muted-foreground hover:bg-muted hover:text-foreground touch:min-h-11">
        <Check aria-hidden className="size-3.5 shrink-0" />
        <span className="flex-1">{all ? "Show fewer" : `${hidden} more finished`}</span>
        <ChevronDown aria-hidden className={all ? "size-3 rotate-180" : "size-3"} />
      </button>
    ),
  };
}
