import { SideScroll } from "@anvil/ui/side-scroll";
import { CircleHelp, Undo2 } from "lucide-react";
import { stepLook } from "../../flows/looks";
import { duration } from "../../threads/format";
import { names as classes, wentBack } from "./flow";
import type { LookProps } from "./rounds";
import { isUrgent, Kind, tookOf } from "./stage";

const STEPS = [15, 30, 60, 120, 300, 600, 1800, 3600, 7200, 21600].map((seconds) => seconds * 1000);

// A row for each stage on one axis of time. What overlaps from top to bottom ran at the same time, and a gap is a wait.
export function Timeline({ reading, chosen, onChoose }: LookProps) {
  const { rows, rounds, stages, from, now, open } = reading;
  const whole = Math.max(1000, now - from);
  const part = (at: number) => `${((at - from) / whole) * 100}%`;
  const every = STEPS.find((step) => whole / step <= 8) ?? whole;
  const ticks = Array.from({ length: Math.floor(whole / every) + 1 }, (_, index) => index * every);
  const begun = rounds.flatMap(({ start, ...round }) => (start === null ? [] : { ...round, start }));
  const names = "sticky left-0 z-10 border-r bg-card p-3";
  const grid = "grid grid-cols-[9rem_minmax(0,1fr)] desk:grid-cols-[14rem_minmax(0,1fr)]";
  return (
    <div className="grid gap-3 *:min-w-0">
      <SideScroll label="Stages over time" className="rounded-lg bg-card shadow-raised">
        <div className="min-w-200 text-sm">
          <div className={classes(grid, "border-b")}>
            <span className={classes(names, "font-medium")}>Stage</span>
            <div className="relative mr-4 h-12">
              {begun.map(({ round, start, back }) => (
                <span key={round} className="absolute top-1 flex items-center gap-1 border-l-2 border-foreground pl-1 font-strong whitespace-nowrap" style={{ left: part(start) }}>
                  {begun.length > 3 ? round : `Round ${round}`}
                  {back && begun.length <= 3 && <Undo2 role="img" aria-label="sent back" className="size-3.5" />}
                </span>
              ))}
              {ticks.map((tick) => (
                <span key={tick} className="absolute bottom-1 pl-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums" style={{ left: part(from + tick) }}>
                  {tick + every / 2 <= whole && duration(tick)}
                </span>
              ))}
            </div>
          </div>
          {rows.map(({ base, label, lead }) => (
            <div key={base} className={classes(grid, "border-b last:border-b-0")}>
              <div className={names}>
                <p className="font-medium">{label}</p>
                <Kind step={lead} />
              </div>
              <div className="relative mr-4">
                {begun.map(({ round, start }) => (
                  <span key={round} aria-hidden className="absolute inset-y-0 border-l border-dashed border-(--line) opacity-50" style={{ left: part(start) }} />
                ))}
                {stages.filter((stage) => stage.base === base).map((stage) => {
                  const { icon: Icon, word, busy } = stepLook(stage.lead);
                  if (stage.start === null) return <span key={stage.id} className="absolute inset-y-0 right-3 flex items-center gap-1.5 text-muted-foreground"><Icon aria-hidden className="size-4" />{word}</span>;
                  const width = ((stage.end ?? now) - stage.start) / whole;
                  const inverted = stage.lead.kind === "agent" && !wentBack(stage.lead) && stage.end !== null;
                  return (
                    <button
                      key={stage.id}
                      type="button"
                      aria-pressed={stage === chosen}
                      aria-label={`${label}, round ${stage.round}, ${word}, ${tookOf(stage, now)}`}
                      title={`Round ${stage.round}: ${word}, ${tookOf(stage, now)}`}
                      onClick={() => onChoose(stage)}
                      className={classes(
                        "absolute top-1/2 flex h-7 min-w-1.5 -translate-y-1/2 items-center gap-1 overflow-clip border-foreground text-xs whitespace-nowrap",
                        inverted ? "bg-foreground text-background" : "bg-card",
                        stage.end === null ? "rounded-l-md border-2 border-r-0 border-dashed" : isUrgent(stage.lead) ? "rounded-md border-2" : "rounded-md border",
                        stage === chosen && "outline-2 outline-offset-2 outline-foreground",
                      )}
                      style={{ left: part(stage.start), width: `${width * 100}%` }}
                    >
                      {width > 0.022 && <Icon aria-hidden className={classes("ml-0.5 size-3.5 shrink-0", busy && "motion-safe:animate-spin")} />}
                      {width > 0.1 && <span className="truncate">{tookOf(stage, now)}</span>}
                    </button>
                  );
                })}
                {open && <span aria-hidden className="absolute inset-y-0 right-0 border-r-2 border-foreground" />}
              </div>
            </div>
          ))}
        </div>
      </SideScroll>
      <ul aria-label="What the bars mean" className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-muted-foreground">
        <li className="flex items-center gap-2"><span aria-hidden className="h-3 w-6 rounded-md border border-foreground bg-foreground" />Filled: an agent that ended well</li>
        <li className="flex items-center gap-2"><span aria-hidden className="h-3 w-6 rounded-md border border-foreground bg-card" />Outlined: automation, a decision, or work that went back</li>
        <li className="flex items-center gap-2"><Undo2 aria-hidden className="size-3.5" /><CircleHelp aria-hidden className="size-3.5" />Did not pass, or could not check: the next round begins</li>
        {open && <li className="flex items-center gap-2"><span aria-hidden className="h-3 w-6 border-2 border-r-0 border-dashed border-foreground" />Dashed: still going</li>}
      </ul>
    </div>
  );
}
