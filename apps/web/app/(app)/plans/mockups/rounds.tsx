import { SideScroll } from "@anvil/ui/side-scroll";
import { Check, CircleDot, Columns2, OctagonX, Undo2 } from "lucide-react";
import { useCallback } from "react";
import { names, reasonOf, type Reading, type Stage } from "./flow";
import { boxOf, Kind, Mark, tookOf } from "./stage";

export type LookProps = { reading: Reading; chosen: Stage | undefined; onChoose: (stage: Stage | undefined) => void };

function outcomeOf({ flow, open, rounds }: Reading, index: number) {
  const { back, end } = rounds[index]!;
  if (back) return { icon: Undo2, words: "Sent back", why: `${back.label}: ${reasonOf(back)}` };
  if (index < rounds.length - 1) return { icon: Check, words: "Went on", why: null };
  if (open) return { icon: CircleDot, words: end === null ? "Now" : "Next", why: null };
  return flow.state === "done" ? { icon: Check, words: "Finished", why: null } : { icon: OctagonX, words: flow.state === "failed" ? "Failed" : "Canceled", why: null };
}

// A row for each stage and a column for each round, so that the same stage is compared from left to right.
export function Rounds({ reading, chosen, onChoose }: LookProps) {
  const { rows, rounds, stages, now } = reading;
  // With few rounds there is room for what each stage said.
  const roomy = rounds.length < 3;
  // It opens at the last round, which is where the flow is now.
  const atEnd = useCallback((table: HTMLTableElement | null) => void table?.parentElement?.scrollTo({ left: table.scrollWidth }), []);
  return (
    <SideScroll label="Stages by round" className="rounded-lg bg-card shadow-raised">
      <table ref={atEnd} className="w-full border-separate border-spacing-0 text-sm">
        <thead>
          <tr className="align-top">
            <th scope="col" className="sticky left-0 z-10 w-36 min-w-36 border-r border-b bg-card p-3 text-left desk:w-60 desk:min-w-60">Stage</th>
            {rounds.map(({ round, ...time }, index) => {
              const { icon: Icon, words, why } = outcomeOf(reading, index);
              return (
                <th key={round} scope="col" className={names("min-w-36 border-b p-3 text-left", index > 0 && "border-l", index === rounds.length - 1 && "bg-muted")}>
                  <span className="flex justify-between gap-2 font-strong">
                    Round {round}
                    <span className="font-normal text-muted-foreground tabular-nums">{tookOf(time, now)}</span>
                  </span>
                  <span className="mt-1 flex items-center gap-1.5">
                    <Icon aria-hidden className="size-4 shrink-0" />
                    {words}
                  </span>
                  {why && <span title={why} className="mt-1 line-clamp-3 text-xs font-normal text-muted-foreground">{why}</span>}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ base, label, lead, beside }) => (
            <tr key={base}>
              <th scope="row" className={names("sticky left-0 z-10 border-r border-b bg-card px-3 py-2 text-left", beside.length > 0 && "border-l-4 border-l-(--line)")}>
                <span className="block">{label}</span>
                <span className="flex flex-wrap gap-x-3">
                  <Kind step={lead} className="text-xs font-normal text-muted-foreground" />
                  {beside.length > 0 && (
                    <span title={`At the same time as ${beside.join(", ")}`} className="inline-flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
                      <Columns2 aria-hidden className="size-3" />
                      parallel
                    </span>
                  )}
                </span>
              </th>
              {rounds.map(({ round }, index) => {
                const own = stages.filter((stage) => stage.base === base && stage.round === round);
                return (
                  <td key={round} className={names("relative border-b p-1.5", index > 0 && "border-l", index === rounds.length - 1 && "bg-muted")}>
                    {own.map((stage) => (
                      <button key={stage.id} type="button" aria-pressed={stage === chosen} onClick={() => onChoose(stage)} className={names("flex min-h-9 w-full flex-wrap items-center justify-between gap-x-2 px-2 py-1 touch:min-h-11", boxOf(stage, stage === chosen))}>
                        <Mark stage={stage} />
                        <span className="text-xs text-muted-foreground tabular-nums">{tookOf(stage, now)}</span>
                        {roomy && reasonOf(stage) && <span className="line-clamp-2 basis-full text-xs text-muted-foreground">{reasonOf(stage)}</span>}
                      </button>
                    ))}
                    {!own.length && <span className="sr-only">Did not run</span>}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </SideScroll>
  );
}
