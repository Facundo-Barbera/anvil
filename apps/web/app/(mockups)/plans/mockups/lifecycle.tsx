"use client";

import { Archive } from "lucide-react";
import { names } from "@/app/(app)/plans/mockups/flow";
import { useDeck, type Deck } from "./deck";
import { Detail } from "./detail";
import type { Item, World } from "./items";
import { Grown, LOUD, Progress, State, tones } from "./pieces";
import { Quiet } from "./quiet";
import { useFew } from "./few";

// The more it needs a person the more room it takes. What ended is one line already, on its way out.
function Entry({ item, deck, open }: { item: Item; deck: Deck; open: boolean }) {
  const small = item.tone === "done";
  const flow = item.run?.flow;
  return (
    <li className="group/entry relative">
      <button
        type="button"
        aria-current={open ? "true" : undefined}
        onClick={() => deck.choose(item)}
        className={names(
          "grid w-full gap-2 rounded-md px-3 text-left hover:bg-tint desk:aria-[current]:bg-tint-strong desk:aria-[current]:shadow-[inset_3px_0_0_var(--foreground)]",
          small ? "py-2" : "py-3",
          item.tone === "you" && "bg-card shadow-raised",
        )}
      >
        <span className="flex items-center gap-2">
          <span className={names("min-w-0 flex-1", small ? "truncate pr-8 text-sm" : "line-clamp-2 font-medium wrap-anywhere")}>{item.title}</span>
        </span>
        <span className="flex flex-wrap items-center justify-between gap-2">
          <Grown item={item} named={!small} />
          {small ? <span className="text-xs text-muted-foreground"><State item={item} /></span> : <span className="truncate text-xs text-muted-foreground">{item.project}</span>}
        </span>
        {!small && (
          <span className="grid gap-1">
            <State item={item} />
            {item.tone === "working" && (flow || item.note) && <span className="truncate text-xs text-muted-foreground">{flow && <><Progress flow={flow} at={deck.world.at} />{item.note && ": "}</>}{item.note}</span>}
            {item.tone !== "working" && item.note && <span className="line-clamp-2 text-xs text-muted-foreground wrap-anywhere">{item.note.replace(/[*`#]/g, "")}</span>}
          </span>
        )}
      </button>
      {small && (
        <button type="button" aria-label={`Put out of the way: ${item.title}`} title="Put it out of the way" onClick={() => deck.settle(item)} className="absolute top-1 right-1 grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-tint-strong hover:text-foreground touch:size-11">
          <Archive aria-hidden className="size-3.5" />
        </button>
      )}
    </li>
  );
}

// One list, and one thing in it for each piece of work, from the first message to the last round.
export function Lifecycle({ world }: { world: World }) {
  const deck = useDeck(world);
  const loud = LOUD.flatMap((tone) => deck.of(tone));
  const ended = useFew(deck.of("done"));
  // Beside the list there is always something open: what is most urgent, until somebody chooses.
  const shown = deck.chosen ?? loud[0] ?? null;
  return (
    <div className="relative grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] desk:grid-cols-[22rem_minmax(0,1fr)]">
      <nav aria-label="Work" className={names("min-h-0 overflow-y-auto border-r bg-sidebar p-2 pb-20", deck.chosen !== null && "phone:hidden")}>
        {LOUD.map((tone) => {
          const own = deck.of(tone);
          const { icon: Icon, name } = tones[tone];
          return own.length > 0 && (
            <section key={tone} aria-label={name} className="pb-3">
              <h2 className="flex items-center gap-1.5 px-3 py-1 text-xs font-medium text-muted-foreground"><Icon aria-hidden className="size-3.5" />{name}<span>{own.length}</span></h2>
              <ul className="grid gap-1">{(tone === "done" ? ended.shown : own).map((item) => <Entry key={item.id} item={item} deck={deck} open={item === shown} />)}</ul>
              {tone === "done" && ended.more}
            </section>
          );
        })}
        {!loud.length && <p className="px-3 py-6 text-sm text-muted-foreground">Nothing goes on, and nothing waits for you.</p>}
        <Quiet deck={deck} items={deck.of("quiet")} count={deck.quiet()} className="border-t pt-2" />
      </nav>
      <div className={names("min-h-0 overflow-y-auto", !deck.chosen && "phone:hidden")}>
        {shown ? <Detail key={shown.id} deck={deck} item={shown} back="All work" besideList focus={deck.chosen !== null} roomy /> : <p className="p-16 text-center text-muted-foreground">Choose something from the list to see how it grew.</p>}
      </div>
      {deck.undo}
    </div>
  );
}
