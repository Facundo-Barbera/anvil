"use client";

import { Button } from "@anvil/ui/components/ui/button";
import { Choice } from "@anvil/ui/choice";
import { usePhone } from "@anvil/ui/phone";
import { FolderGit2, Layers, Minus, Plus } from "lucide-react";
import Link from "next/link";
import { useState, type KeyboardEvent } from "react";
import { names } from "@/app/(app)/plans/mockups/flow";
import { useDeck, type Deck } from "./deck";
import { Detail } from "./detail";
import type { Item, World } from "./items";
import { Counts, kinds, LOUD, Progress, Sign, Since, tones } from "./pieces";
import { Quiet } from "./quiet";
import { useFew } from "./few";

const EVERY = "";

// A line of a console: what it is, what it does this moment, and for how long.
function Row({ item, deck }: { item: Item; deck: Deck }) {
  const { icon: Icon, name } = kinds[item.kind];
  const flow = item.run?.flow;
  return (
    <button
      type="button"
      data-row
      aria-current={deck.chosen === item ? "true" : undefined}
      onClick={() => deck.choose(item)}
      onFocus={() => deck.chosen && deck.choose(item)}
      className="grid w-full grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 border-l-4 border-l-transparent px-3 py-2 text-left hover:bg-muted aria-[current]:border-l-foreground aria-[current]:bg-accent"
    >
      <Sign item={item} className="row-span-2 self-start" />
      <span className={names("truncate phone:line-clamp-2 phone:whitespace-normal", (item.tone === "you" || item.tone === "blocked") && "font-strong", item.tone === "working" && "font-medium")}>{item.title}</span>
      <span className="text-right text-xs text-muted-foreground"><Since item={item} /></span>
      <span className="truncate text-sm text-muted-foreground phone:line-clamp-2 phone:whitespace-normal">
        <span className={names(item.tone !== "done" && "text-foreground")}>{item.word}</span>
        {item.tone !== "done" && item.note && `: ${item.note.replace(/[*`#\n]+/g, " ")}`}
      </span>
      <span className="inline-flex items-center justify-end gap-1.5 text-xs whitespace-nowrap text-muted-foreground">
        {flow && <span className="phone:hidden"><Progress flow={flow} at={deck.world.at} /></span>}
        <Icon aria-hidden className="size-3.5" />
        {name}
      </span>
    </button>
  );
}

// The arrows walk through the lines, and what is open beside them follows.
function walk(event: KeyboardEvent<HTMLElement>) {
  const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
  if (!step) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-row]")];
  const next = rows[rows.indexOf(document.activeElement as HTMLElement) + step];
  if (!next) return;
  event.preventDefault();
  next.focus();
}

function Project({ name, deck, alone }: { name: string; deck: Deck; alone: boolean }) {
  const { repository } = deck.world.projects.find((project) => project.name === name)!;
  const own = deck.items.filter(({ project }) => project === name);
  const loud = LOUD.flatMap((tone) => own.filter((item) => item.tone === tone));
  const { shown, more } = useFew(loud);
  return (
    <section aria-label={name} className="overflow-clip rounded-lg bg-card shadow-raised">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b px-4 py-3">
        <h2 className="inline-flex items-center gap-2"><FolderGit2 aria-hidden className="size-4" />{name}</h2>
        {repository && <span className="text-xs text-muted-foreground phone:hidden">{repository}</span>}
        <span className="flex flex-wrap gap-3 text-xs text-muted-foreground desk:ml-auto"><Counts of={(tone) => own.filter((item) => item.tone === tone).length} /></span>
      </header>
      {loud.length > 0 && <div className="divide-y">{shown.map((item) => <Row key={item.id} item={item} deck={deck} />)}{more}</div>}
      {!loud.length && alone && <p className="px-4 py-6 text-sm text-muted-foreground">Nothing goes on here, and nothing waits for you.</p>}
      <Quiet deck={deck} items={own.filter(({ tone }) => tone === "quiet")} count={deck.quiet(name)} className="border-t px-2 py-1" />
    </section>
  );
}

// The repository comes first. A project with nothing to say is one line, however much happened in it.
export function Projects({ world }: { world: World }) {
  const deck = useDeck(world);
  const phone = usePhone();
  const [picked, setPicked] = useState(EVERY);
  const { chosen } = deck;
  const loudIn = (name: string) => deck.items.filter(({ project, tone }) => project === name && tone !== "quiet").length;
  // The one that waits for the person comes first, and then the one with the most going on.
  const rank = (name: string) => deck.of("you").filter(({ project }) => project === name).length * 1000 + loudIn(name);
  const sorted = world.projects.toSorted((one, other) => rank(other.name) - rank(one.name));
  const active = sorted.filter(({ name }) => loudIn(name) > 0);
  const still = sorted.filter(({ name }) => loudIn(name) === 0);
  const shown = picked === EVERY ? active : sorted.filter(({ name }) => name === picked);
  const rail = "grid min-h-9 w-full gap-1 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted aria-pressed:bg-accent aria-pressed:font-medium";
  return (
    <div className={names("relative grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)]", chosen ? "desk:grid-cols-[13rem_minmax(0,1fr)_minmax(0,28rem)]" : "desk:grid-cols-[13rem_minmax(0,1fr)]")}>
      <nav aria-label="Projects" className="flex min-h-0 flex-col gap-0.5 overflow-y-auto border-r bg-sidebar p-2 phone:hidden">
        <button type="button" aria-pressed={picked === EVERY} onClick={() => setPicked(EVERY)} className={rail}>
          <span className="flex items-center gap-2"><Layers aria-hidden className="size-4" />All projects</span>
        </button>
        {active.map(({ name }) => (
          <button key={name} type="button" aria-pressed={picked === name} onClick={() => setPicked(name)} className={rail}>
            <span className="flex items-center gap-2"><FolderGit2 aria-hidden className="size-4 shrink-0" /><span className="truncate">{name}</span></span>
            <span className="flex flex-wrap gap-x-3 gap-y-0.5 pl-6 text-xs font-normal text-muted-foreground"><Counts short of={(tone) => deck.of(tone).filter(({ project }) => project === name).length} /></span>
          </button>
        ))}
        {still.length > 0 && (
          <>
            <p className="px-2 pt-4 pb-1 text-xs text-muted-foreground">Nothing to say</p>
            {still.map(({ name }) => (
              <button key={name} type="button" aria-pressed={picked === name} onClick={() => setPicked(name)} className="flex min-h-7 items-center gap-2 rounded-md px-2 text-left text-xs text-muted-foreground hover:bg-muted hover:text-foreground aria-pressed:bg-accent aria-pressed:text-foreground">
                <Minus aria-hidden className="size-3" /><span className="truncate">{name}</span>
              </button>
            ))}
          </>
        )}
      </nav>
      <div className="flex min-h-0 min-w-0 flex-col">
        <div className="flex items-center gap-2 border-b px-2 py-1 desk:hidden">
          <Choice label="Project" value={picked} onChange={setPicked} options={[{ value: EVERY, label: "All projects" }, ...sorted.map(({ name }) => ({ value: name, label: name, note: loudIn(name) ? String(loudIn(name)) : "quiet" }))]} />
        </div>
        <div onKeyDown={walk} className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto p-4 *:min-w-0">
          {shown.map(({ name }) => <Project key={name} name={name} deck={deck} alone={picked !== EVERY} />)}
          {!shown.length && <p className="p-8 text-center text-muted-foreground">Nothing goes on in any project, and nothing waits for you.</p>}
          {picked === EVERY && still.length > 0 && <p className="px-2 text-xs text-muted-foreground">{still.length} {still.length === 1 ? "project has" : "projects have"} nothing to say: {still.map(({ name }) => name).join(", ")}</p>}
        </div>
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t bg-sidebar px-4 py-2 text-xs text-muted-foreground">
          <span className="touch:hidden"><kbd>Up</kbd> and <kbd>Down</kbd> move, <kbd>Enter</kbd> opens beside, <kbd>Esc</kbd> closes</span>
          <span className="desk:hidden">{tones.working.count(deck.of("working").length)}</span>
          <Button variant="secondary" render={<Link href="/threads" prefetch={false} />}><Plus aria-hidden />New thread{picked !== EVERY && ` in ${picked}`}</Button>
        </footer>
      </div>
      {chosen && (
        <div onKeyDown={walk} className="min-h-0 overflow-y-auto border-l bg-background phone:absolute phone:inset-0 phone:z-20 phone:border-l-0">
          <Detail key={chosen.id} deck={deck} item={chosen} back="Close" focus={phone} />
        </div>
      )}
      {deck.undo}
    </div>
  );
}
