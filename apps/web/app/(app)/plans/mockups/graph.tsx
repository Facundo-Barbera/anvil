import { Button } from "@anvil/ui/components/ui/button";
import { SideScroll } from "@anvil/ui/side-scroll";
import { ArrowRight, CircleSlash, Maximize, RotateCw, Undo2, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { stepLook } from "../../flows/looks";
import { AHEAD, names, reasonOf, wentBack, type Reading, type Stage } from "./flow";
import { nodesOf, place, returnsOf, SHOWN, type FlowNode, type NodeLine, type Return } from "./nodes";
import type { LookProps } from "./rounds";
import { isUrgent } from "./stage";

// What a node says on its edge while a way back is looked at, and which of its rounds it is about.
export type Tag = { icon: LucideIcon; words: string; stages: Stage[] };

// Under this the graph goes from top to bottom.
const NARROW = 600;

function Badge({ stage, strong }: { stage: Stage; strong: boolean }) {
  const { icon: Icon, word, busy } = stepLook(stage.lead);
  return (
    <span title={`Round ${stage.round}: ${word}`} className={names("-mx-1 flex min-w-0 gap-1 rounded-sm px-1 text-xs/5", strong && "bg-foreground font-strong text-background")}>
      <Icon aria-hidden className={names("mt-[3px] size-3.5 shrink-0", busy && "motion-safe:animate-spin")} />
      <span className="sr-only">, round {stage.round}: </span>
      <span aria-hidden className="tabular-nums">{stage.round}</span>
      <span className="line-clamp-3">{word}</span>
    </span>
  );
}

// Sheets behind a node, one for each round before the last, at most two.
const STACK = ["none", "4px 4px 0 -1px var(--card), 4px 4px 0 0 var(--line)", "4px 4px 0 -1px var(--card), 4px 4px 0 0 var(--line), 8px 8px 0 -1px var(--card), 8px 8px 0 0 var(--line)"];

type FlowProps = {
  label: string;
  nodes: FlowNode[];
  lines: NodeLine[];
  tags?: Map<string, Tag>;
  // Whether what has no tag steps back.
  faded?: boolean;
  chosen: Stage | undefined;
  onChoose: (node: FlowNode) => void;
};

// Small nodes joined by lines that only go forward, from left to right, or from top to bottom on a phone.
export function Flow({ label, nodes, lines, tags, faded, chosen, onChoose }: FlowProps) {
  const [room, setRoom] = useState<number>();
  const list = useRef<HTMLUListElement>(null);
  const measure = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const watch = new ResizeObserver(() => setRoom(element.clientWidth));
    watch.observe(element);
    return () => watch.disconnect();
  }, []);
  const placed = useMemo(() => (room ? place(nodes, lines, room, room < NARROW) : undefined), [nodes, lines, room]);
  // The details take room from the graph, so the chosen node is brought back into sight.
  useEffect(() => {
    if (chosen) list.current?.querySelector("[aria-pressed=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [chosen, room]);

  const drawn = placed && (
    <div className="relative mx-auto" style={{ width: placed.width, height: placed.height }}>
      <svg aria-hidden width={placed.width} height={placed.height} className={names("absolute inset-0 text-(--line)", faded && "opacity-55")}>
        <path d={placed.edges.map(({ line }) => line).join("")} fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d={placed.edges.map(({ head }) => head).join("")} fill="currentColor" />
      </svg>
      <ul ref={list} aria-label={label} className="size-full">
        {nodes.map((node) => {
          const { x, y, width, height } = placed.boxes.get(node.key)!;
          const { stages } = node;
          const last = stages.at(-1);
          const tag = tags?.get(node.key);
          const isChosen = chosen !== undefined && stages.includes(chosen);
          const isAhead = !last || AHEAD.includes(last.lead.state);
          const hidden = stages.length > SHOWN ? stages.length - SHOWN + 1 : 0;
          // A round that is looked at is never one of those that are only counted.
          const shown = stages.filter((stage, index) => index >= hidden || tag?.stages.includes(stage)).slice(0, hidden ? SHOWN - 1 : SHOWN);
          return (
            <li key={node.key} className={names("absolute", faded && !tag && "opacity-55 focus-within:opacity-100 hover:opacity-100")} style={{ left: x, top: y, width, height }}>
              <button
                type="button"
                aria-pressed={isChosen}
                disabled={!last}
                onClick={() => onChoose(node)}
                style={{ boxShadow: STACK[Math.min(2, Math.max(0, stages.length - 1))] }}
                className={names(
                  "grid size-full scroll-mt-4 scroll-mb-[62cqh] content-center rounded-md px-1.5 text-left xl:scroll-mb-4",
                  isAhead ? "border border-dashed border-(--line) bg-background text-muted-foreground" : names("bg-card hover:bg-(--card-hover)", "border", tag || isUrgent(last.lead) ? "border-foreground" : "border-(--line)"),
                  isChosen ? "outline-2 outline-offset-2 outline-foreground" : (tag || (last && isUrgent(last.lead))) && "outline-1 outline-foreground",
                )}
              >
                <span title={node.label} className="line-clamp-3 text-base/5 font-medium">{node.label}</span>
                {hidden > 0 && <span className="flex h-5 items-center text-xs text-muted-foreground"><span className="sr-only">, </span>{stages.length - shown.length} more rounds</span>}
                {shown.map((stage) => <Badge key={stage.id} stage={stage} strong={Boolean(tag?.stages.includes(stage)) || (stage === chosen && stages.length > 1)} />)}
                {!last && (
                  <span className="flex h-5 items-center gap-1.5 text-xs">
                    <CircleSlash aria-hidden className="size-3.5 shrink-0" />
                    Not this round
                  </span>
                )}
              </button>
              {tag && (
                <span className="pointer-events-none absolute -top-3 left-2 inline-flex items-center gap-1 rounded-full bg-foreground px-2 text-xs/5 font-medium whitespace-nowrap text-background">
                  <tag.icon aria-hidden className="size-3" />
                  {tag.words}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
  return (
    <div ref={measure} className="min-h-20 min-w-0">
      {drawn && (placed.width > room! ? <SideScroll label={`${label}, as a graph`}>{drawn}</SideScroll> : drawn)}
    </div>
  );
}

// What the check said in one word, and where the work went from there.
export function WentBack({ from, to }: Return) {
  const { word } = stepLook(from.steps.find(wentBack) ?? from.lead);
  return (
    <span className="flex flex-wrap items-center gap-x-2 font-medium">
      {from.label}: {word.toLowerCase()}
      {to && (
        <span className="inline-flex items-center gap-2">
          <ArrowRight aria-hidden className="size-3.5 shrink-0" />
          {to.base === from.base ? "it ran again" : `back to “${to.label.replace(/^Fix: /, "")}”`}
        </span>
      )}
    </span>
  );
}

// The other rounds of a stage, below its details.
export function OtherRounds({ reading, chosen, onChoose }: LookProps & { reading: Reading; chosen: Stage }) {
  const stages = nodesOf(reading).nodes.find((node) => node.stages.includes(chosen))!.stages;
  if (stages.length < 2) return null;
  return (
    <section aria-label="Rounds of this stage" className="grid gap-2">
      <h3>Rounds of this stage</h3>
      <p className="flex flex-wrap gap-1">
        {stages.map((stage) => {
          const { icon: Icon, word } = stepLook(stage.lead);
          return (
            <Button key={stage.id} variant={stage === chosen ? "default" : "secondary"} aria-pressed={stage === chosen} onClick={() => onChoose(stage)}>
              <Icon aria-hidden />
              Round {stage.round}: {word}
            </Button>
          );
        })}
      </p>
    </section>
  );
}

// Each stage once, as a stack of its rounds. What went back is said in words below, and a press shows both of its ends.
export function Graph({ reading, chosen, onChoose }: LookProps) {
  const [looked, setLooked] = useState<number>();
  const graph = useRef<HTMLElement>(null);
  const { nodes, lines } = useMemo(() => nodesOf(reading), [reading]);
  const returns = returnsOf(reading);
  const back = returns.find(({ round }) => round === looked);
  const keyOf = (stage: Stage) => nodes.find(({ stages }) => stages.includes(stage))!.key;
  const tags = new Map<string, Tag>();
  if (back) {
    const { from, to } = back;
    tags.set(keyOf(from), { icon: Undo2, words: "Sent back", stages: [from] });
    if (to && keyOf(to) === keyOf(from)) tags.set(keyOf(from), { icon: Undo2, words: "Ran again", stages: [from, to] });
    else if (to) tags.set(keyOf(to), { icon: RotateCw, words: "Started again", stages: [to] });
  }
  return (
    <div className="grid gap-6 *:min-w-0">
      <section ref={graph} aria-label="Stages" className="grid scroll-mt-4 gap-2 *:min-w-0 phone:scroll-mt-16">
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-2 touch:min-h-11">
          <p className="text-sm text-muted-foreground">
            {back ? `Round ${back.round} went back. Its two ends are marked.` : "The number before each state is its round. A stack is a stage that ran in several rounds."}
          </p>
          {back && (
            <Button variant="secondary" onClick={() => setLooked(undefined)}>
              <Maximize aria-hidden />
              Show all
            </Button>
          )}
        </div>
        <div className="rounded-lg border">
          <Flow
            label="Stages"
            nodes={nodes}
            lines={lines}
            tags={tags}
            faded={Boolean(back)}
            chosen={chosen}
            onChoose={(node) => {
              onChoose(tags.get(node.key)?.stages[0] ?? node.stages.at(-1));
              setLooked(undefined);
            }}
          />
        </div>
      </section>
      <section className="grid gap-2">
        <h2>{returns.length ? `Went back ${returns.length} ${returns.length === 1 ? "time" : "times"}` : "Nothing went back"}</h2>
        {returns.length > 0 && (
          <ol className="grid gap-px overflow-clip rounded-lg bg-border shadow-raised">
            {returns.map((item) => (
              <li key={item.round} className="grid">
                <button
                  type="button"
                  aria-pressed={item === back}
                  onClick={() => {
                    setLooked(item === back ? undefined : item.round);
                    onChoose(undefined);
                    if (item !== back) graph.current?.scrollIntoView({ block: "nearest" });
                  }}
                  className={names("grid gap-x-4 gap-y-1 border-l-4 bg-card px-4 py-3 text-left text-sm/5 hover:bg-(--card-hover) desk:grid-cols-[9rem_minmax(0,1fr)]", item === back ? "border-l-foreground" : "border-l-transparent")}
                >
                  <span className="flex items-center gap-2 self-start font-strong">
                    <Undo2 aria-hidden className="size-4 shrink-0" />
                    Round {item.round}
                    {item === back && <span className="font-normal text-muted-foreground">shown</span>}
                  </span>
                  <span className="grid gap-1">
                    <WentBack {...item} />
                    <span className={names("text-muted-foreground", item !== back && "line-clamp-2")}>{reasonOf(item.from)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
