import { ArrowDown, ChevronRight, Columns2, Undo2 } from "lucide-react";
import { stepLook } from "../../flows/looks";
import { names, reasonOf, type Group, type Reading, type Stage } from "./flow";
import type { LookProps } from "./rounds";
import { boxOf, Kind, Mark, tookOf } from "./stage";

// The stages of a round in order, with what ran at the same time as one piece.
function piecesOf(own: Stage[], groups: Group[]) {
  const seen = new Set<Stage>();
  return own.flatMap((stage): Stage[][][] => {
    if (seen.has(stage)) return [];
    const group = groups.find(({ branches }) => branches.some(([first]) => first === stage));
    // A branch can go on into the next round, and there it belongs to that round.
    const branches = group ? group.branches.map((branch) => branch.filter((item) => own.includes(item))).filter(({ length }) => length) : [[stage]];
    branches.flat().forEach((item) => seen.add(item));
    return [branches];
  });
}

function Box({ stage, reading, chosen, onChoose }: LookProps & { stage: Stage }) {
  const said = reasonOf(stage);
  return (
    <button type="button" aria-pressed={stage === chosen} onClick={() => onChoose(stage)} className={names("grid w-full gap-1 px-3 py-1.5 text-sm *:min-w-0", boxOf(stage, stage === chosen))}>
      <span className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="font-medium">{stage.label}</span>
        <span className="flex items-center gap-3 text-xs text-muted-foreground">
          <Kind step={stage.lead} />
          <span className="tabular-nums">{tookOf(stage, reading.now)}</span>
        </span>
      </span>
      <span className="flex min-w-0 items-center gap-3">
        <Mark stage={stage} className="shrink-0" />
        {said && <span className="truncate text-xs text-muted-foreground">{said}</span>}
      </span>
    </button>
  );
}

function Chapter({ index, ...look }: LookProps & { index: number }) {
  const { rounds, groups, now }: Reading = look.reading;
  const { round, stages, back, ...time } = rounds[index]!;
  return (
    <details open={index === rounds.length - 1} className="group rounded-lg bg-card shadow-raised">
      <summary className="grid list-none grid-cols-[1rem_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-lg p-4 hover:bg-(--card-hover) [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="mt-0.5 size-4 text-muted-foreground group-open:rotate-90 motion-safe:transition-transform" />
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="font-strong">Round {round}</span>
          <span className="text-sm text-muted-foreground tabular-nums">{tookOf(time, now)}</span>
          {/* Every stage of the round in one line, so that a closed one still says what happened in it. */}
          <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs group-open:hidden">
            {stages.map((stage) => {
              const { icon: Icon, word } = stepLook(stage.lead);
              return (
                <span key={stage.id} className="inline-flex items-center gap-1">
                  <Icon role="img" aria-label={word} className="size-3.5" />
                  {stage.label}
                </span>
              );
            })}
          </span>
        </span>
        {back && (
          <span className="col-start-2 flex gap-2 text-sm/5">
            <Undo2 aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span className="line-clamp-2">
              <span className="font-medium">Sent back by “{back.label}”.</span> {reasonOf(back)}
            </span>
          </span>
        )}
      </summary>
      <ol className="grid gap-1 px-4 pb-4">
        {piecesOf(stages, groups).map((branches, at) => (
          <li key={branches[0]![0]!.id} className="grid gap-1">
            {at > 0 && <ArrowDown aria-hidden className="mx-auto size-3 text-muted-foreground" />}
            {branches.length > 1 ? (
              <div className="grid gap-2 rounded-lg border border-dashed border-(--line) p-2">
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Columns2 aria-hidden className="size-3.5" />
                  At the same time
                </p>
                <div className="grid items-start gap-2 sm:grid-flow-col sm:auto-cols-fr">
                  {branches.map((branch) => (
                    <div key={branch[0]!.id} className="grid gap-1">
                      {branch.map((stage) => <Box key={stage.id} stage={stage} {...look} />)}
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              branches[0]!.map((stage) => <Box key={stage.id} stage={stage} {...look} />)
            )}
          </li>
        ))}
      </ol>
    </details>
  );
}

// The rounds as chapters, the last one first and open. One that is over is a line with what it did and why it went back.
export const Chapters = (look: LookProps) => (
  <div className="grid gap-3">
    {look.reading.rounds.map((_, index) => <Chapter key={index} index={index} {...look} />).reverse()}
  </div>
);
