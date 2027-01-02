import { Button } from "@anvil/ui/components/ui/button";
import { ArrowDown, ArrowLeft, ArrowRight, Check, ChevronRight, CircleDot, OctagonX, Repeat, RotateCw, Undo2 } from "lucide-react";
import { useMemo, useState } from "react";
import { names, reasonOf } from "./flow";
import { Flow, WentBack, type Tag } from "./graph";
import { nodesOf, reaches, returnsOf, type FlowNode } from "./nodes";
import type { LookProps } from "./rounds";

const Down = () => <ArrowDown aria-hidden className="mx-auto size-5 text-(--line)" />;

// What repeats is inside of a frame that shows one round at a time. Why it went back, and the way to the next round, are on
// the edge where the round ends.
export function Loop({ reading, chosen, onChoose }: LookProps) {
  const { rounds, open: isGoing, flow } = reading;
  const [index, setIndex] = useState(rounds.length - 1);
  const [open, setOpen] = useState(true);
  const { round } = rounds[index]!;
  const { nodes, lines } = useMemo(() => nodesOf(reading), [reading]);
  const { before, after, inside, parts } = useMemo(() => {
    const repeats = nodes.filter(({ stages }) => stages.length > 1);
    const isInside = ({ key }: FlowNode) => repeats.some((node) => reaches(lines, node.key, key)) && repeats.some((node) => reaches(lines, key, node.key));
    const inside = nodes.filter(isInside);
    const after = nodes.filter((node) => !inside.includes(node) && inside.some(({ key }) => reaches(lines, key, node.key)));
    const within = (own: FlowNode[]) => lines.filter(({ from, to }) => own.some(({ key }) => key === from) && own.some(({ key }) => key === to));
    const before = nodes.filter((node) => !inside.includes(node) && !after.includes(node));
    return { before, after, inside: inside.map((node) => ({ ...node, stages: node.stages.filter((stage) => stage.round === round) })), parts: { before: within(before), after: within(after), inside: within(inside) } };
  }, [nodes, lines, round]);
  const returns = returnsOf(reading);
  const back = returns.find((item) => item.round === round);
  const began = returns.find(({ to }) => to?.round === round)?.to;
  const tags = new Map<string, Tag>();
  const keyOf = (id: string) => inside.find(({ stages }) => stages.some((stage) => stage.id === id))?.key;
  const put = (id: string | undefined, tag: Tag) => {
    const key = id && keyOf(id);
    if (key) tags.set(key, tag);
  };
  put(began?.id, { icon: RotateCw, words: "Started here", stages: [] });
  put(back?.from.id, { icon: Undo2, words: "Sent back", stages: [] });
  const choose = (node: FlowNode) => onChoose(node.stages.at(-1));
  const turn = (to: number) => {
    setIndex(to);
    onChoose(undefined);
  };
  const isLast = index === rounds.length - 1;
  const ending = isLast && isGoing ? { icon: CircleDot, words: "This round is not over yet" } : isLast && flow.state !== "done" ? { icon: OctagonX, words: "The flow ended in this round" } : { icon: Check, words: "Nothing went back in this round, so the loop ended" };

  return (
    <div className="grid gap-2 *:min-w-0">
      {before.length > 0 && (
        <>
          <p className="text-sm text-muted-foreground">{inside.length ? "Before the loop" : "No stage of this flow ran twice, so there is no loop"}</p>
          <Flow label="Before the loop" nodes={before} lines={parts.before} chosen={chosen} onChoose={choose} />
        </>
      )}
      {inside.length > 0 && (
        <>
          {before.length > 0 && <Down />}
          <section aria-label="Loop" className="overflow-clip rounded-lg border-2 border-(--line)">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 bg-muted px-3 py-2">
              <h2>
                <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-h-8 items-center gap-2 rounded-md hover:text-muted-foreground touch:min-h-11">
                  <ChevronRight aria-hidden className={names("size-4 motion-safe:transition-transform", open && "rotate-90")} />
                  <Repeat aria-hidden className="size-4" />
                  Loop, {rounds.length} rounds
                </button>
              </h2>
              {open && (
                <div role="group" aria-label="Round" className="flex flex-wrap gap-1 desk:ml-auto">
                  {rounds.map(({ round: number, back: sent }, at) => {
                    const Icon = sent ? Undo2 : at < rounds.length - 1 || flow.state === "done" ? Check : isGoing ? CircleDot : OctagonX;
                    return (
                      <Button key={number} variant={at === index ? "default" : "secondary"} aria-pressed={at === index} aria-label={`Round ${number}${sent ? ", went back" : ""}`} onClick={() => turn(at)}>
                        <Icon aria-hidden />
                        {number}
                      </Button>
                    );
                  })}
                </div>
              )}
            </div>
            {open ? (
              <>
                <Flow label={`Round ${round}`} nodes={inside} lines={parts.inside} tags={tags} chosen={chosen} onChoose={choose} />
                <div className="grid gap-3 border-t-2 border-(--line) bg-muted p-3 text-sm/5 desk:grid-cols-[minmax(0,1fr)_auto] desk:items-end">
                  <div className="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-2 gap-y-1">
                    {back ? <Undo2 aria-hidden className="mt-0.5 size-4" /> : <ending.icon aria-hidden className="mt-0.5 size-4" />}
                    <span className="font-strong">{back ? `Round ${round} went back` : ending.words}</span>
                    {back && (
                      <span className="col-start-2 grid gap-1">
                        <WentBack {...back} />
                        <span className="text-muted-foreground">{reasonOf(back.from)}</span>
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {index > 0 && (
                      <Button variant="secondary" onClick={() => turn(index - 1)}>
                        <ArrowLeft aria-hidden />
                        Round {rounds[index - 1]!.round}
                      </Button>
                    )}
                    {!isLast && (
                      <Button onClick={() => turn(index + 1)}>
                        Round {rounds[index + 1]!.round}
                        <ArrowRight aria-hidden />
                      </Button>
                    )}
                  </div>
                </div>
              </>
            ) : (
              <ol className="grid gap-2 p-3 text-sm/5">
                {returns.map((item) => (
                  <li key={item.round} className="grid grid-cols-[1rem_4.5rem_minmax(0,1fr)] gap-x-2">
                    <Undo2 aria-hidden className="mt-0.5 size-4" />
                    Round {item.round}
                    <WentBack {...item} />
                  </li>
                ))}
              </ol>
            )}
          </section>
        </>
      )}
      {after.length > 0 && (
        <>
          <Down />
          <p className="text-sm text-muted-foreground">After the loop</p>
          <Flow label="After the loop" nodes={after} lines={parts.after} chosen={chosen} onChoose={choose} />
        </>
      )}
    </div>
  );
}
