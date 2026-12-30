"use client";

import { Search, type LucideIcon } from "lucide-react";
import { Dialog } from "radix-ui";
import { useId, useState, type KeyboardEvent } from "react";
import { cn } from "./cn";

type PaletteItem = { id: string; label: string; icon: LucideIcon; note?: string; words?: string; onSelect: () => void };

// Groups in the order they show. `few` is how many items show before anything is written.
export type PaletteGroup = { name: string; items: PaletteItem[]; few?: number };

type PaletteProps = { label: string; open: boolean; onOpenChange: (open: boolean) => void; groups: PaletteGroup[] };

const SHOWN = 50;

// Every word has to be somewhere. The whole name counts most, then the start of a word in it.
function scoreOf({ label, note, words: more }: PaletteItem, words: string[]) {
  const name = label.toLowerCase();
  const text = `${name} ${note ?? ""} ${more ?? ""}`.toLowerCase();
  if (!words.every((word) => text.includes(word))) return -1;
  if (name === words.join(" ")) return Infinity;
  return words.reduce((sum, word) => sum + (` ${name}`.includes(` ${word}`) ? 2 : name.includes(word) ? 1 : 0), 0);
}

function search(groups: PaletteGroup[], words: string[]) {
  if (!words.length) return groups.map(({ name, items, few }) => ({ name, items: items.slice(0, few) }));
  return groups
    .map(({ name, items }) => {
      const scored = items.map((item) => ({ item, score: scoreOf(item, words) })).filter(({ score }) => score >= 0);
      scored.sort((a, b) => (a.score === b.score ? 0 : b.score - a.score));
      return { name, best: scored[0]?.score ?? 0, items: scored.slice(0, SHOWN).map(({ item }) => item) };
    })
    .sort((a, b) => (a.best === b.best ? 0 : b.best - a.best));
}

function Results({ label, groups, onDone }: Pick<PaletteProps, "label" | "groups"> & { onDone: () => void }) {
  const id = useId();
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const found = search(groups, words).filter(({ items }) => items.length);
  const all = found.flatMap(({ items }) => items);
  const active = all[Math.min(at, all.length - 1)];
  const optionId = (item: PaletteItem) => `${id}-${item.id}`;

  function choose(item: PaletteItem) {
    onDone();
    item.onSelect();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || !active) return;
    const index = all.indexOf(active);
    const next = {
      ArrowDown: (index + 1) % all.length,
      ArrowUp: (index - 1 + all.length) % all.length,
      PageDown: Math.min(index + 8, all.length - 1),
      PageUp: Math.max(index - 8, 0),
    }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      setAt(next);
      document.getElementById(optionId(all[next]))?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(active);
    }
  }

  return (
    <>
      <div className="flex items-center gap-3 border-b px-4">
        <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <input
          role="combobox"
          aria-expanded
          aria-label={label}
          aria-controls={`${id}-list`}
          aria-activedescendant={active && optionId(active)}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          placeholder={label}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setAt(0);
          }}
          onKeyDown={onKeyDown}
          className="h-12 min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground max-md:text-heading"
        />
      </div>
      <div id={`${id}-list`} role="listbox" aria-label="Results" className="min-h-0 overflow-y-auto p-2">
        {found.map(({ name, items }) => (
          <div key={name} role="group" aria-label={name} className="not-first:mt-3">
            <div aria-hidden className="px-2 pb-1 text-xs text-muted-foreground">
              {name}
            </div>
            {items.map((item) => (
              <div
                key={item.id}
                id={optionId(item)}
                role="option"
                aria-selected={item === active}
                onPointerMove={() => item !== active && setAt(all.indexOf(item))}
                onClick={() => choose(item)}
                className={cn(
                  "relative flex min-h-9 cursor-pointer items-center gap-3 rounded-md px-2 text-sm max-md:min-h-11",
                  "aria-selected:bg-tint-strong aria-selected:before:absolute aria-selected:before:inset-y-2 aria-selected:before:left-0 aria-selected:before:w-0.5 aria-selected:before:bg-ring",
                )}
              >
                <item.icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.note && <span className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">{item.note}</span>}
              </div>
            ))}
          </div>
        ))}
        {!all.length && <p className="px-2 py-8 text-center text-sm text-muted-foreground">Nothing matches.</p>}
      </div>
      <p role="status" className="sr-only">
        {words.length > 0 && `${all.length} ${all.length === 1 ? "result" : "results"}`}
      </p>
      <p aria-hidden className="border-t px-4 py-2 text-xs text-muted-foreground max-md:hidden">
        Up and Down to move, Enter to open, Esc to close
      </p>
    </>
  );
}

export function Palette({ label, open, onOpenChange, groups }: PaletteProps) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-background/60" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-[12dvh] left-1/2 z-50 flex max-h-[min(32rem,76dvh)] w-160 max-w-[calc(100vw-1rem)] -translate-x-1/2 flex-col overflow-hidden rounded-lg bg-card text-card-foreground shadow-floating max-md:top-2"
        >
          <Dialog.Title className="sr-only">{label}</Dialog.Title>
          <Results label={label} groups={groups} onDone={() => onOpenChange(false)} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
