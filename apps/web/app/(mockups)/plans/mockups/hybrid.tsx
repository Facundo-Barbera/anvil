"use client";

import { Button } from "@anvil/ui/components/ui/button";
import { Archive, ArrowUpRight, CircleCheck, FolderGit2, House } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { names } from "@/app/(app)/plans/mockups/flow";
import { useDeck, type Deck } from "./deck";
import { Detail } from "./detail";
import type { Item, World } from "./items";
import { Grown, kinds, LOUD, Progress, Sign, Since, State, tones, Track } from "./pieces";
import { Quiet } from "./quiet";
import { useFew } from "./few";

type Props = { item: Item; deck: Deck };

// A line of the sidebar: how it stands, what it is called, and what kind of thing it is.
function Line({ item, deck }: Props) {
  const { icon: Icon, name } = kinds[item.kind];
  return (
    <button type="button" aria-current={deck.chosen === item ? "true" : undefined} onClick={() => deck.choose(item)} className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-muted aria-[current]:bg-accent aria-[current]:shadow-[inset_2px_0_0_var(--foreground)] touch:min-h-11">
      <Sign item={item} className="size-5" />
      <span className="sr-only">{item.word}: </span>
      <span className={names("min-w-0 flex-1 truncate", item.tone === "you" && "font-strong", item.tone === "done" ? "text-muted-foreground" : "font-medium")}>{item.title}</span>
      <Icon role="img" aria-label={name} className="size-3.5 shrink-0 text-muted-foreground" />
    </button>
  );
}

// What goes on in a project, without what waits for the person, which stands above all projects.
function Group({ name, items, deck }: { name: string; items: Item[]; deck: Deck }) {
  const { shown, more } = useFew(items);
  return (
    <section aria-label={name} className="pt-3">
      <h2 className="flex items-center gap-1.5 px-2 py-1 text-xs font-medium text-muted-foreground"><FolderGit2 aria-hidden className="size-3.5" />{name}</h2>
      {shown.map((item) => <Line key={item.id} item={item} deck={deck} />)}
      {more}
    </section>
  );
}

function Side({ deck, hidden }: { deck: Deck; hidden: boolean }) {
  const you = deck.of("you");
  const going = (name: string) => LOUD.slice(1).flatMap((tone) => deck.of(tone).filter(({ project }) => project === name));
  const active = deck.world.projects.filter(({ name }) => going(name).length > 0);
  const still = deck.world.projects.filter(({ name }) => !going(name).length && !you.some(({ project }) => project === name));
  return (
    <nav aria-label="Work" className={names("min-h-0 overflow-y-auto border-r bg-sidebar p-2 desk:pb-8", hidden && "phone:hidden")}>
      <button type="button" aria-current={deck.chosen ? undefined : "true"} onClick={deck.close} className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm font-medium hover:bg-muted aria-[current]:bg-accent phone:hidden">
        <House aria-hidden className="size-4" />Now
      </button>
      {you.length > 0 && (
        <section aria-label="Needs you" className="pt-3">
          <h2 className="px-2 py-1 text-xs">Needs you <span className="font-normal">{you.length}</span></h2>
          {you.map((item) => <Line key={item.id} item={item} deck={deck} />)}
        </section>
      )}
      {active.map(({ name }) => <Group key={name} name={name} items={going(name)} deck={deck} />)}
      <div className="mt-4 border-t pt-2">
        {still.length > 0 && <p className="px-2 py-1 text-xs text-muted-foreground">Nothing to say: {still.map(({ name }) => name).join(", ")}</p>}
        <Quiet deck={deck} items={deck.of("quiet")} count={deck.quiet()} />
      </div>
    </nav>
  );
}

// What waits for the person, with enough of it to know what the decision is about.
function Ask({ item, deck }: Props) {
  const { icon: Icon, name } = kinds[item.kind];
  const flow = item.run?.flow;
  const steps = item.kind === "plan" ? item.plan?.outline?.steps : undefined;
  return (
    <li className="grid content-start gap-3 rounded-lg border-2 border-foreground bg-card p-4">
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5"><Icon aria-hidden className="size-3.5" />{name}</span>
        <span className="truncate">{item.project}</span>
      </div>
      <h3 className="wrap-anywhere"><button type="button" onClick={() => deck.choose(item)} className="text-left hover:underline">{item.title}</button></h3>
      {item.note && <p className="line-clamp-3 text-sm wrap-anywhere">{item.note}</p>}
      {steps && <ol className="grid gap-0.5 border-l-2 pl-3 text-sm text-muted-foreground">{steps.slice(0, 3).map(({ title }, index) => <li key={index} className="truncate">{index + 1}. {title}</li>)}{steps.length > 3 && <li>and {steps.length - 3} more</li>}</ol>}
      {flow && <Track flow={flow} at={deck.world.at} last />}
      <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
        <State item={item} />
        <span className="flex gap-2">
          <Button variant="secondary" onClick={() => deck.choose(item)}>Look at it</Button>
          {item.open && <Button render={<Link href={item.open.href} prefetch={false} />}>{item.open.label}<ArrowUpRight aria-hidden /></Button>}
        </span>
      </div>
    </li>
  );
}

function Going({ item, deck }: Props) {
  const flow = item.run?.flow;
  return (
    <li>
      <button type="button" onClick={() => deck.choose(item)} className="grid w-full grid-cols-[1.5rem_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2 px-3 py-3 text-left hover:bg-muted">
        <Sign item={item} />
        <span className="grid gap-1">
          <span className="font-medium wrap-anywhere">{item.title}</span>
          <span className="line-clamp-2 text-sm text-muted-foreground wrap-anywhere">{item.word}{item.note && `: ${item.note.replace(/[*`#]/g, "")}`}</span>
        </span>
        <span className="grid justify-items-end gap-1 text-xs text-muted-foreground">
          <Since item={item} />
          <Grown item={item} />
        </span>
        {flow && item.tone === "working" && (
          <span className="col-start-2 col-end-4 flex flex-wrap items-center gap-x-4 gap-y-1">
            <Track flow={flow} at={deck.world.at} last />
            <span className="text-xs text-muted-foreground"><Progress flow={flow} at={deck.world.at} /></span>
          </span>
        )}
      </button>
    </li>
  );
}

const Ended = ({ item, deck }: Props) => (
  <li className="flex items-center">
    <button type="button" onClick={() => deck.choose(item)} className="flex min-h-9 min-w-0 flex-1 items-center gap-3 px-3 text-left text-sm hover:bg-muted touch:min-h-11">
      <Sign item={item} />
      <span className="min-w-0 flex-1 truncate">{item.title}</span>
      <span className="text-xs text-muted-foreground"><Since item={item} /></span>
    </button>
    <Button variant="ghost" aria-label={`Put out of the way: ${item.title}`} title="Put it out of the way" onClick={() => deck.settle(item)}><Archive aria-hidden /></Button>
  </li>
);

function Part({ name, count, children }: { name: string; count: number; children: ReactNode }) {
  if (!count) return null;
  return (
    <section aria-label={name} className="grid gap-2 *:min-w-0">
      <h2 className="text-sm">{name} <span className="font-normal text-muted-foreground">{count}</span></h2>
      {children}
    </section>
  );
}

// The page for somebody who was away: what waits, what goes on, what broke, what ended, and nothing else.
function Now({ deck }: { deck: Deck }) {
  const [you, working, blocked, done] = LOUD.map((tone) => deck.of(tone));
  const ended = useFew(done);
  const said = [you.length && tones.you.count(you.length), working.length && `${working.length} ${working.length === 1 ? "is" : "are"} working`, blocked.length && `${blocked.length} stopped short`].filter(Boolean);
  const list = "divide-y overflow-clip rounded-lg bg-card shadow-raised";
  return (
    <div className="mx-auto grid w-full max-w-240 gap-8 p-4 pb-24 *:min-w-0 desk:px-8 desk:pt-8">
      <h1 className="text-lg text-balance">
        {said.length ? `${said.join(". ")}.` : <span className="inline-flex items-center gap-2"><CircleCheck aria-hidden className="size-5" />Nothing needs you, and nothing goes on.</span>}
      </h1>
      <Part name="Needs you" count={you.length}><ul className="grid gap-4 xl:grid-cols-2">{you.map((item) => <Ask key={item.id} item={item} deck={deck} />)}</ul></Part>
      <Part name="Working" count={working.length}><ul className={list}>{working.map((item) => <Going key={item.id} item={item} deck={deck} />)}</ul></Part>
      <Part name="Blocked" count={blocked.length}><ul className={list}>{blocked.map((item) => <Going key={item.id} item={item} deck={deck} />)}</ul></Part>
      <Part name="Finished since you looked" count={done.length}><ul className={list}>{ended.shown.map((item) => <Ended key={item.id} item={item} deck={deck} />)}</ul>{ended.more}</Part>
    </div>
  );
}

// The shapes of the first proposal, the projects of the second and the one line for each piece of work of the third.
export function Hybrid({ world }: { world: World }) {
  const deck = useDeck(world);
  const [tab, setTab] = useState<"now" | "all">("now");
  const { chosen } = deck;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] desk:grid-cols-[18rem_minmax(0,1fr)]">
        <Side deck={deck} hidden={chosen !== null || tab !== "all"} />
        <div className={names("min-h-0 overflow-y-auto", !chosen && tab === "all" && "phone:hidden")}>
          {chosen ? <Detail key={chosen.id} deck={deck} item={chosen} back={tab === "all" ? "Back" : "Now"} roomy /> : <Now deck={deck} />}
        </div>
      </div>
      {!chosen && (
        <div role="group" aria-label="What to show" className="grid grid-cols-2 border-t bg-sidebar pb-[env(safe-area-inset-bottom)] desk:hidden">
          {([["now", House, "Now"], ["all", FolderGit2, "Projects"]] as const).map(([value, Icon, label]) => (
            <button key={value} type="button" aria-pressed={tab === value} onClick={() => setTab(value)} className="flex min-h-12 items-center justify-center gap-2 border-t-2 border-transparent text-sm aria-pressed:border-foreground aria-pressed:font-strong">
              <Icon aria-hidden className="size-4" />{label}
            </button>
          ))}
        </div>
      )}
      {deck.undo}
    </div>
  );
}
