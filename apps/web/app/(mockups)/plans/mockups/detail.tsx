"use client";

import { Button } from "@anvil/ui/button";
import { Disclosure } from "@anvil/ui/disclosure";
import { Markdown } from "@anvil/ui/markdown";
import { Archive, ArrowLeft, ArrowUpRight, Check, CircleDashed, Undo2, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { stepLook } from "@/app/(app)/flows/looks";
import { AHEAD, names, read, reasonOf, type Flow, type Reading, type Stage } from "@/app/(app)/plans/mockups/flow";
import { isUrgent, Kind as DoneBy, tookOf } from "@/app/(app)/plans/mockups/stage";
import { useWhole, type Deck } from "./deck";
import type { Item, Kind } from "./items";
import { kinds, plain, STAGES, State } from "./pieces";

function ThreadPart({ item, said, loading }: { item: Item; said: string | null; loading: boolean }) {
  return (
    <div className="grid gap-4">
      <div className="ml-auto max-w-[56ch] rounded-lg rounded-br-none bg-tint-strong p-3 wrap-anywhere">
        <p className="text-xs text-muted-foreground">{item.by === "you" ? "You asked" : `${item.by} asked`}</p>
        <p className="line-clamp-8 whitespace-pre-wrap">{item.thread!.opening}</p>
      </div>
      {said ? (
        <div className="max-w-[72ch] rounded-lg rounded-bl-none bg-card p-3 shadow-raised">
          <p className="pb-1 text-xs text-muted-foreground">The agent said last</p>
          <Markdown>{said}</Markdown>
        </div>
      ) : (
        <p role="status" className="text-sm text-muted-foreground">{loading ? "Opening the conversation" : "The agent wrote nothing yet."}</p>
      )}
    </div>
  );
}

function PlanPart({ plan }: { plan: NonNullable<Item["plan"]> }) {
  return (
    <div className="grid max-w-[76ch] gap-4 rounded-lg bg-card p-4 shadow-raised *:min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
        <span className="text-sm text-muted-foreground">Version {plan.version}</span>
        <span className={names("inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-sm font-medium", plan.approved ? "border border-foreground" : "border border-dashed border-foreground")}>
          {plan.approved ? <Check aria-hidden className="size-3.5" /> : <CircleDashed aria-hidden className="size-3.5" />}
          {plan.word}
        </span>
      </div>
      {plan.outline ? (
        <>
          {plan.outline.goal && <p className="wrap-anywhere">{plan.outline.goal}</p>}
          <ol className="grid gap-3">
            {plan.outline.steps.map(({ title, changes, check }, index) => (
              <li key={index} className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-2 text-sm wrap-anywhere">
                <span aria-hidden className="text-muted-foreground tabular-nums">{index + 1}</span>
                <span className="grid gap-0.5">
                  <span className="font-medium">{title}</span>
                  {changes && <span className="text-muted-foreground">{changes}</span>}
                  {check && <span className="inline-flex items-start gap-1.5 text-muted-foreground"><Check aria-hidden className="mt-0.5 size-3 shrink-0" />{check}</span>}
                </span>
              </li>
            ))}
          </ol>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">The steps of an old plan are on its own page.</p>
      )}
    </div>
  );
}

function StageRow({ stage, reading }: { stage: Stage; reading: Reading }) {
  const { lead, label, end } = stage;
  const { icon: Icon, word, busy } = stepLook(lead);
  const ahead = AHEAD.includes(lead.state);
  const loud = isUrgent(lead) || (!ahead && end === null);
  const why = reasonOf(stage);
  const took = tookOf(stage, reading.now);
  return (
    <li className={names("grid grid-cols-[1.25rem_minmax(0,1fr)_auto] gap-x-2 rounded-md px-2 py-1.5 text-sm", loud && "bg-tint-strong", lead.state === "yours" && "outline-2 -outline-offset-2 outline-foreground", ahead && "text-muted-foreground")}>
      <Icon aria-hidden className={names("size-4", busy && "motion-safe:animate-spin")} />
      <span className="grid gap-0.5 wrap-anywhere">
        <span className={names(!ahead && "font-medium")}>{plain(label)}</span>
        {(loud || why) && !ahead && <span className="line-clamp-2 text-xs text-muted-foreground">{loud ? <DoneBy step={lead} /> : why}</span>}
      </span>
      <span className="text-right text-xs">
        {word}
        {took && !ahead && <span className="block text-muted-foreground tabular-nums">{took}</span>}
      </span>
    </li>
  );
}

// The round it is in, open, and every earlier one as the reason it was not the last.
function FlowPart({ flow, at }: { flow: Flow; at: number }) {
  const reading = useMemo(() => read(flow, at), [flow, at]);
  const rounds = reading.rounds.toReversed();
  const [latest, ...earlier] = rounds;
  const rows = (stages: Stage[]) => <ol className="grid gap-0.5">{stages.map((stage) => <StageRow key={stage.id} stage={stage} reading={reading} />)}</ol>;
  return (
    <div className="grid max-w-[76ch] gap-4 *:min-w-0">
      {flow.failure && (
        <div className="grid gap-1 rounded-lg border-2 border-foreground p-3 text-sm wrap-anywhere">
          <p className="font-strong">Why it stopped{flow.failure.step && `, at “${flow.failure.step}”`}</p>
          <p className="line-clamp-8 whitespace-pre-wrap">{flow.failure.reason}</p>
        </div>
      )}
      <section aria-label={`Round ${latest!.round}`} className="grid gap-2 rounded-lg bg-card p-3 shadow-raised">
        <h4 className="px-2 text-sm">{rounds.length > 1 ? `Round ${latest!.round}, ${reading.open ? "now" : "the last"}` : reading.open ? "Now" : "What ran"}</h4>
        {rows(latest!.stages)}
      </section>
      {earlier.map(({ round, stages, back }) => (
        <Disclosure key={round} title={`Round ${round}`} badge={back && <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"><Undo2 aria-hidden className="size-3.5" />sent back by “{plain(back.label)}”</span>}>
          {back && reasonOf(back) && <p className="px-2 text-sm text-muted-foreground">{reasonOf(back)}</p>}
          {rows(stages)}
        </Disclosure>
      ))}
    </div>
  );
}

const wordOf = (item: Item, stage: Kind) => (stage === "thread" ? item.thread?.word : stage === "plan" ? item.plan && `Version ${item.plan.version}, ${item.plan.word.toLowerCase()}` : item.run?.word);

type DetailProps = {
  deck: Deck;
  item: Item;
  back: string;
  // Where the list stays beside it there is nothing to go back to.
  besideList?: boolean;
  // A list that is walked through with the arrows keeps the focus.
  focus?: boolean;
  only?: Kind;
  roomy?: boolean;
};

// Everything about one piece of work in one place: what it was, what it is now, and the one thing to do next.
export function Detail({ deck, item, back, besideList, focus = true, only, roomy }: DetailProps) {
  const { said, flow, loading, missing } = useWhole(item, deck.world.recorded);
  const [asked, setAsked] = useState<Kind>();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focus) title.current?.focus();
  }, [item.id, focus]);
  const has = { thread: item.thread, plan: item.plan, flow: item.run };
  const shown = asked && has[asked] ? asked : only && has[only] ? only : item.kind;
  const putAway = item.tone === "done" || item.tone === "blocked";
  return (
    <article aria-label={item.title} onKeyDown={({ key }) => key === "Escape" && deck.close()} className={names("grid content-start gap-5 p-4 pb-20 *:min-w-0", roomy && "mx-auto w-full max-w-240 desk:px-8 desk:pt-6")}>
      <header className="grid gap-3">
        <div className="flex items-center justify-between gap-2">
          <Button variant="ghost" onClick={deck.close} className={names("-ml-2", besideList && "desk:hidden")}>
            {roomy ? <ArrowLeft aria-hidden /> : <X aria-hidden />}
            {back}
          </Button>
          <span className="truncate text-xs text-muted-foreground">{item.project}, by {item.by}</span>
        </div>
        <h2 ref={title} tabIndex={-1} className={names("wrap-anywhere text-balance", roomy && "text-title")}>{item.title}</h2>
        <State item={item} />
        {item.note && item.tone !== "done" && <p className="line-clamp-4 max-w-[72ch] whitespace-pre-wrap wrap-anywhere">{item.note}</p>}
        <div className="flex flex-wrap gap-2 empty:hidden">
          {item.open && (
            <Button asChild variant={item.tone === "you" ? "primary" : "soft"}>
              <Link href={item.open.href} prefetch={false}>{item.open.label}<ArrowUpRight aria-hidden /></Link>
            </Button>
          )}
          {putAway && <Button onClick={() => deck.settle(item)}><Archive aria-hidden />Put it out of the way</Button>}
        </div>
      </header>
      <nav aria-label="How it grew" className="grid grid-cols-3">
        {STAGES.map((stage, index) => {
          const { icon: Icon, name } = kinds[stage];
          const there = Boolean(has[stage]);
          return (
            <button
              key={stage}
              type="button"
              disabled={!there}
              aria-pressed={shown === stage}
              onClick={() => setAsked(stage)}
              className={names(
                "relative grid content-start justify-items-start gap-1 border-t-2 pt-2 pr-3 pb-2 text-left text-sm disabled:cursor-default",
                there ? "border-foreground" : "border-dashed border-(--line) text-muted-foreground",
                index > 0 && "pl-2",
                shown === stage && "bg-tint-strong",
              )}
            >
              <span className={names("inline-flex items-center gap-1.5", shown === stage && "font-strong underline underline-offset-4")}><Icon aria-hidden className="size-4" />{name}</span>
              <span className="text-xs text-muted-foreground">{wordOf(item, stage) ?? (stage === "thread" ? "Written by hand" : "Not needed so far")}</span>
            </button>
          );
        })}
      </nav>
      {missing && <p role="status" className="text-sm">A part of this could not be loaded. Open it in anvil to see all of it.</p>}
      {shown === "thread" && <ThreadPart item={item} said={said} loading={loading} />}
      {shown === "plan" && <PlanPart plan={item.plan!} />}
      {shown === "flow" && (flow ? <FlowPart flow={flow} at={deck.world.at} /> : !missing && <p role="status" className="text-sm text-muted-foreground">Opening the steps</p>)}
    </article>
  );
}
