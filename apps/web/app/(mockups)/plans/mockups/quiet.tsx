"use client";

import { ChevronRight, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { names } from "@/app/(app)/plans/mockups/flow";
import { When } from "@/app/(app)/threads/when";
import type { Deck } from "./deck";
import type { Item } from "./items";
import { kinds, tones } from "./pieces";

// One line, without an icon for its state: it has nothing to say, and its word is there for who looks for it.
function QuietRow({ item, deck, note }: { item: Item; deck: Deck; note?: string }) {
  const { icon: Icon, name } = kinds[item.kind];
  return (
    <li>
      <button type="button" aria-current={deck.chosen === item ? "true" : undefined} onClick={() => deck.choose(item)} className="flex min-h-7 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-muted-foreground hover:bg-tint hover:text-foreground aria-[current]:bg-tint-strong aria-[current]:text-foreground touch:min-h-11">
        <Icon role="img" aria-label={name} className="size-3 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{item.title}</span>
        <span className="max-w-32 truncate">{note ?? item.word}</span>
        <span className="w-16 shrink-0 text-right"><When at={item.since} show="short" /></span>
      </button>
    </li>
  );
}

type QuietProps = { deck: Deck; items: Item[]; count: number; label?: string; note?: (item: Item) => string | undefined; icon?: LucideIcon; className?: string; children?: ReactNode };

// Where everything goes that has nothing to say: one line that only counts, until somebody opens it.
export function Quiet({ deck, items, count, label, note, icon: Icon = tones.quiet.icon, className }: QuietProps) {
  const [open, setOpen] = useState(false);
  if (!count) return null;
  return (
    <section aria-label="Out of the way" className={className}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-muted-foreground hover:text-foreground touch:min-h-11">
        <Icon aria-hidden className="size-3.5 shrink-0" />
        <span className="flex-1">{label ?? tones.quiet.count(count)}</span>
        <ChevronRight aria-hidden className={names("size-3 motion-safe:transition-transform", open && "rotate-90")} />
      </button>
      {open && (
        <>
          <ul>{items.map((item) => <QuietRow key={item.id} item={item} deck={deck} note={note?.(item)} />)}</ul>
          {count > items.length && <p className="px-2 py-1 text-xs text-muted-foreground">And {(count - items.length).toLocaleString("en")} older ones, which the real lists have.</p>}
        </>
      )}
    </section>
  );
}
