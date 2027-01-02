"use client";

import { ToggleGroup, ToggleGroupItem } from "@anvil/ui/components/ui/toggle-group";
import { CornerDownRight } from "lucide-react";
import { useState, type ReactNode } from "react";
import { names } from "@/app/(app)/plans/mockups/flow";
import { useDeck, type Deck } from "./deck";
import { Detail } from "./detail";
import type { Item, Kind, Tone, World } from "./items";
import { kinds, LOUD, Progress, State, STAGES, tones, Track } from "./pieces";
import { Quiet } from "./quiet";
import { useFew } from "./few";

type CardProps = { item: Item; deck: Deck };

const Title = ({ children }: { children: ReactNode }) => <span className="line-clamp-2 font-medium wrap-anywhere">{children}</span>;
const Where = ({ item }: { item: Item }) => <span className="truncate text-xs text-muted-foreground">{item.project}</span>;
const strong = ({ tone }: Item) => (tone === "you" || tone === "blocked" ? "border-2 border-foreground" : "border border-(--line)/50");

// Somebody talking: a bubble with its tail, and the last thing that was said.
function Bubble({ item, deck }: CardProps) {
  return (
    <button type="button" aria-current={deck.chosen === item ? "true" : undefined} onClick={() => deck.choose(item)} className={names("relative mb-2 grid w-full gap-2 rounded-lg rounded-bl-none bg-card p-3 text-left hover:bg-(--card-hover) aria-[current]:outline-2 aria-[current]:outline-offset-2 aria-[current]:outline-foreground", strong(item))}>
      <Title>{item.title}</Title>
      {item.note && <span className="line-clamp-2 text-sm text-muted-foreground wrap-anywhere">{item.note.replace(/[*`#]/g, "")}</span>}
      <span className="flex flex-wrap items-center justify-between gap-2"><State item={item} /><Where item={item} /></span>
      <span aria-hidden className={names("absolute top-full size-3 border-foreground bg-card [clip-path:polygon(0_0,100%_0,0_100%)]", item.tone === "you" || item.tone === "blocked" ? "-left-0.5 bg-foreground" : "-left-px bg-(--line)/50")} />
    </button>
  );
}

// A sheet of paper: a folded corner, numbered lines, and a place for the decision at the end.
function Sheet({ item, deck }: CardProps) {
  const plan = item.plan!;
  const steps = plan.outline?.steps ?? [];
  return (
    <button type="button" aria-current={deck.chosen === item ? "true" : undefined} onClick={() => deck.choose(item)} className={names("relative grid w-full bg-card text-left hover:bg-(--card-hover) aria-[current]:outline-2 aria-[current]:outline-offset-2 aria-[current]:outline-foreground", strong(item))}>
      <span aria-hidden className="absolute -top-0.5 -right-0.5 size-6 bg-[linear-gradient(to_bottom_left,var(--background)_49%,var(--foreground)_49%,var(--foreground)_54%,var(--accent)_54%)]" />
      <span className="grid gap-1 p-3 pr-8">
        <span className="text-xs text-muted-foreground">Version {plan.version}</span>
        <Title>{item.title}</Title>
      </span>
      {steps.length > 0 && (
        <span className="grid border-t text-sm">
          {steps.slice(0, 4).map(({ title }, index) => (
            <span key={index} className="grid grid-cols-[2rem_minmax(0,1fr)] border-b border-dashed">
              <span className="border-r py-1 text-center text-xs text-muted-foreground tabular-nums">{index + 1}</span>
              <span className="truncate px-2 py-1">{title}</span>
            </span>
          ))}
          {steps.length > 4 && <span className="px-2 py-1 text-xs text-muted-foreground">and {steps.length - 4} more</span>}
        </span>
      )}
      <span className="flex flex-wrap items-center justify-between gap-2 p-3"><State item={item} /><Where item={item} /></span>
    </button>
  );
}

// A track that something moves along: wide and low, with its rounds from left to right.
function Rail({ item, deck }: CardProps) {
  const { at } = deck.world;
  const flow = item.run!.flow;
  return (
    <button type="button" aria-current={deck.chosen === item ? "true" : undefined} onClick={() => deck.choose(item)} className={names("grid w-full gap-3 rounded-md border-x-4! bg-card p-3 text-left hover:bg-(--card-hover) aria-[current]:outline-2 aria-[current]:outline-offset-2 aria-[current]:outline-foreground", strong(item))}>
      <span className="flex items-start justify-between gap-3">
        <Title>{item.title}</Title>
        {flow && <span className="shrink-0 text-xs text-muted-foreground tabular-nums"><Progress flow={flow} at={at} /></span>}
      </span>
      {flow && <Track flow={flow} at={at} />}
      <span className="flex flex-wrap items-center justify-between gap-2"><State item={item} /><Where item={item} /></span>
      {item.note && (
        <span className="flex items-start gap-1.5 text-sm wrap-anywhere">
          <CornerDownRight aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
          <span className="line-clamp-2">{item.note}</span>
        </span>
      )}
    </button>
  );
}

const forms: Record<Kind, (props: CardProps) => ReactNode> = { thread: Bubble, plan: Sheet, flow: Rail };
const partOf: Record<Kind, (item: Item) => unknown> = { thread: ({ thread }) => thread, plan: ({ plan }) => plan, flow: ({ run }) => run };

function Column({ kind, deck, tone, hidden }: { kind: Kind; deck: Deck; tone: Tone | ""; hidden: boolean }) {
  const { icon: Icon, many, is } = kinds[kind];
  const Form = forms[kind];
  const own = deck.items.filter((item) => item.kind === kind);
  const loud = LOUD.flatMap((each) => own.filter((item) => item.tone === each && (!tone || tone === each)));
  const { shown, more } = useFew(loud);
  // What grew into something else has nothing more to say here. It is louder in the column of what it became.
  const grown = deck.items.filter((item) => item.kind !== kind && partOf[kind](item) && item.tone !== "quiet");
  const quiet = own.filter((item) => item.tone === "quiet");
  const put = quiet.filter(({ id }) => deck.world.items.some((item) => item.id === id && item.tone !== "quiet")).length;
  return (
    <section aria-label={many} className={names("flex min-h-0 flex-col desk:border-r desk:last:border-r-0 phone:flex-1", hidden && "phone:hidden")}>
      <header className="flex items-center gap-3 px-4 py-3 phone:hidden">
        <Icon aria-hidden className="size-5" />
        <span className="grid min-w-0">
          <h2>{many}</h2>
          <span className="truncate text-xs text-muted-foreground">{is}</span>
        </span>
      </header>
      <div className="grid min-h-0 flex-1 content-start gap-3 overflow-y-auto p-4 pt-1 pb-20 *:min-w-0">
        {shown.map((item) => <Form key={item.id} item={item} deck={deck} />)}
        {more}
        {!loud.length && <p className="rounded-md border border-dashed border-(--line)/50 p-4 text-sm text-muted-foreground">{tone ? `None of them: ${tones[tone].name.toLowerCase()}.` : `No ${many.toLowerCase()} have anything to say.`}</p>}
        {!tone && <Quiet deck={deck} items={[...grown, ...quiet]} count={deck.world.quiet[kind] + put + grown.length} note={(item) => (item.kind !== kind ? `went on as a ${item.kind}` : undefined)} />}
      </div>
    </section>
  );
}

// Three things that never look alike: what you talk to, what you decide about, and what runs.
export function Entities({ world }: { world: World }) {
  const deck = useDeck(world);
  const [tone, setTone] = useState<Tone | "">("");
  const [tab, setTab] = useState<Kind>(() => deck.of("you")[0]?.kind ?? "flow");
  const { chosen } = deck;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 overflow-x-auto border-b px-4 py-2 [scrollbar-width:none]">
        <ToggleGroup aria-label="Show only" value={tone ? [tone] : []} onValueChange={([next]) => setTone(next ?? "")} className="flex-nowrap">
          {LOUD.map((each) => {
            const { icon: Icon, count } = tones[each];
            return <ToggleGroupItem key={each} value={each} className="whitespace-nowrap"><Icon aria-hidden />{count(deck.of(each).length)}</ToggleGroupItem>;
          })}
        </ToggleGroup>
      </div>
      <div role="group" aria-label="What to show" className="grid grid-cols-3 border-b desk:hidden">
        {STAGES.map((kind) => {
          const { icon: Icon, many } = kinds[kind];
          const you = deck.of("you").filter((item) => item.kind === kind).length;
          return (
            <button key={kind} type="button" aria-pressed={tab === kind} onClick={() => setTab(kind)} className="flex min-h-12 items-center justify-center gap-1.5 border-b-2 border-transparent text-sm aria-pressed:border-foreground aria-pressed:font-strong">
              <Icon aria-hidden className="size-4" />{many}
              {you > 0 && <span className="rounded-md bg-foreground px-1.5 text-xs text-background"><span className="sr-only">, needs you: </span>{you}</span>}
            </button>
          );
        })}
      </div>
      <div className="flex min-h-0 flex-1 desk:grid desk:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.5fr)]">
        {STAGES.map((kind) => <Column key={kind} kind={kind} deck={deck} tone={tone} hidden={tab !== kind} />)}
      </div>
      {chosen && (
        <div className="absolute inset-y-0 right-0 z-20 w-full overflow-y-auto border-l bg-background desk:w-[min(38rem,60%)] desk:shadow-floating">
          <Detail key={chosen.id} deck={deck} item={chosen} back="Close" />
        </div>
      )}
      {deck.undo}
    </div>
  );
}
