"use client";

import { Archive, Check, FileText, Hourglass, LoaderCircle, MessageCircleQuestion, MessageSquare, OctagonX, Undo2, Workflow, type LucideIcon } from "lucide-react";
import { useMemo } from "react";
import { Elapsed } from "@/app/(app)/elapsed";
import { stepLook } from "@/app/(app)/flows/looks";
import { AHEAD, names, read, wentBack, type Flow, type Stage } from "@/app/(app)/plans/mockups/flow";
import { When } from "@/app/(app)/threads/when";
import { toneNames, type Item, type Kind, type Tone } from "./items";

// Each tone has one icon, one weight and one word, so that any two of them still differ in black and white.
export const tones: Record<Tone, { icon: LucideIcon; name: string; count: (count: number) => string }> = {
  you: { icon: MessageCircleQuestion, name: toneNames.you, count: (count) => `${count} ${count === 1 ? "needs" : "need"} you` },
  working: { icon: LoaderCircle, name: toneNames.working, count: (count) => `${count} working` },
  blocked: { icon: OctagonX, name: toneNames.blocked, count: (count) => `${count} blocked` },
  done: { icon: Check, name: toneNames.done, count: (count) => `${count} finished` },
  quiet: { icon: Archive, name: toneNames.quiet, count: (count) => `${count.toLocaleString("en")} out of the way` },
};
export const LOUD = ["you", "working", "blocked", "done"] as const;

export const kinds: Record<Kind, { icon: LucideIcon; name: string; many: string; is: string }> = {
  thread: { icon: MessageSquare, name: "Thread", many: "Threads", is: "A conversation with one agent" },
  plan: { icon: FileText, name: "Plan", many: "Plans", is: "A document you decide about" },
  flow: { icon: Workflow, name: "Flow", many: "Flows", is: "Steps that run in rounds" },
};

const waits = { icon: Hourglass };
const lookOf = ({ tone, still }: Item) => (still ? waits : tones[tone]);
const turns = ({ tone, still }: Item) => tone === "working" && !still && "motion-safe:animate-spin";

// The state as one icon. The box around it says how loud it is: filled, a strong line, or none.
export function Sign({ item, className }: { item: Item; className?: string }) {
  const { icon: Icon } = lookOf(item);
  const { tone } = item;
  return (
    <span
      className={names(
        "grid size-6 shrink-0 place-items-center rounded-md",
        tone === "you" && "bg-foreground text-background",
        tone === "blocked" && "border-2 border-foreground",
        tone === "quiet" && "text-muted-foreground",
        className,
      )}
    >
      <Icon aria-hidden className={names("size-4", turns(item))} />
    </span>
  );
}

// How long it has been like that. What goes on counts, and what ended says when.
export const Since = ({ item: { tone, since } }: { item: Item }) => (tone === "working" ? <Elapsed from={since} /> : <When at={since} />);

// The state with its words, which are those of anvil and not only the name of the group.
export function State({ item, since = true }: { item: Item; since?: boolean }) {
  const { icon: Icon } = lookOf(item);
  const { tone, word } = item;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <span
        className={names(
          "inline-flex items-center gap-1.5",
          tone === "you" && "rounded-md bg-foreground px-2 py-1 font-strong text-background",
          tone === "blocked" && "rounded-md border-2 border-foreground px-1.5 py-0.5 font-strong",
          (tone === "working" || tone === "done") && "font-medium",
          tone === "quiet" && "text-muted-foreground",
        )}
      >
        <Icon aria-hidden className={names("size-4 shrink-0", turns(item))} />
        {word}
      </span>
      {since && <span className="text-xs text-muted-foreground"><Since item={item} /></span>}
    </span>
  );
}

// How many there are of each loud tone, as icons and words.
export function Counts({ of, short }: { of: (tone: Tone) => number; short?: boolean }) {
  return LOUD.filter((tone) => of(tone) > 0).map((tone) => {
    const { icon: Icon, count } = tones[tone];
    return (
      <span key={tone} className={names("inline-flex items-center gap-1 whitespace-nowrap", tone === "you" && "font-strong text-foreground", tone !== "done" && "text-foreground")}>
        <Icon aria-hidden className="size-3.5" />
        {short ? <><span className="sr-only">{count(of(tone))}</span><span aria-hidden>{of(tone)}</span></> : count(of(tone))}
      </span>
    );
  });
}

const reached = (item: Item): Record<Kind, boolean> => ({ thread: item.thread !== null, plan: item.plan !== null, flow: item.run !== null });
export const STAGES = ["thread", "plan", "flow"] as const;

// How far a piece of work grew, as three shapes on a line. The ones it got to are filled, and the last of them is where it is.
export function Grown({ item, named }: { item: Item; named?: boolean }) {
  const has = reached(item);
  return (
    <span role="img" aria-label={`Grew from ${STAGES.filter((stage) => has[stage]).map((stage) => kinds[stage].name.toLowerCase()).join(" to ")}`} className="inline-flex items-center">
      {STAGES.map((stage, index) => {
        const { icon: Icon, name } = kinds[stage];
        return (
          <span key={stage} aria-hidden className="inline-flex items-center">
            {index > 0 && <span className={names("w-2.5 border-t", has[stage] ? "border-foreground" : "border-dashed border-(--line)")} />}
            <span
              className={names(
                "inline-flex h-5 items-center gap-1 rounded-md border px-1 text-xs",
                item.kind === stage ? "border-foreground bg-foreground text-background" : has[stage] ? "border-foreground" : "border-dashed border-(--line) text-muted-foreground",
              )}
            >
              <Icon className="size-3" />
              {named && item.kind === stage && name}
            </span>
          </span>
        );
      })}
    </span>
  );
}

const pipOf = ({ lead }: Stage) =>
  AHEAD.includes(lead.state) ? "border-dashed border-(--line) text-transparent"
  : lead.state === "yours" ? "border-foreground bg-foreground text-background"
  : ["running", "starting", "waiting", "failed", "stuck"].includes(lead.state) ? "border-2 border-foreground"
  : wentBack(lead) ? "border-foreground border-l-4"
  : "border-transparent bg-tint-strong";

export const plain = (label: string) => label.replace(/ · round \d+$/, "");

// A flow as a track: a box for each stage, in rounds. What runs side by side is stacked in one box of the track.
export function Track({ flow, at, last }: { flow: Flow; at: number; last?: boolean }) {
  const { rounds, stages } = useMemo(() => read(flow, at), [flow, at]);
  const over = stages.filter(({ lead }) => lead.state === "done").length;
  const shown = last ? rounds.slice(-1) : rounds;
  return (
    <span role="img" aria-label={`Round ${rounds.at(-1)?.round ?? 1}, ${over} of ${stages.length} stages done`} className="flex flex-wrap items-center gap-x-1.5 gap-y-2">
      {shown.map(({ round, stages: own, back }, index) => (
        <span key={round} aria-hidden className="inline-flex items-center gap-1.5">
          <span className="inline-flex items-center rounded-md border border-(--line)/40 p-0.5">
            {rounds.length > 1 && <span className="px-1 text-xs text-muted-foreground">{round}</span>}
            <span className="inline-flex gap-0.5">
              {own.map((stage) => {
                const { icon: Icon, word, busy } = stepLook(stage.lead);
                return (
                  <span key={stage.id} title={`${stage.label}: ${word}`} className={names("grid size-4.5 place-items-center rounded-md border", pipOf(stage))}>
                    <Icon className={names("size-2.5", busy && "motion-safe:animate-spin")} />
                  </span>
                );
              })}
            </span>
          </span>
          {index < shown.length - 1 && (back ? <Undo2 className="size-3 text-muted-foreground" /> : <span className="w-1.5 border-t border-(--line)" />)}
        </span>
      ))}
    </span>
  );
}

// Where a flow is, in words that a row has room for.
export function Progress({ flow, at }: { flow: Flow; at: number }) {
  const { rounds, stages } = useMemo(() => read(flow, at), [flow, at]);
  const over = stages.filter(({ lead }) => lead.state === "done").length;
  return <>{rounds.length > 1 && `Round ${rounds.at(-1)!.round}, `}{over} of {stages.length} stages</>;
}
