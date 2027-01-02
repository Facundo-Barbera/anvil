import { Facts } from "@anvil/ui/facts";
import { Markdown } from "@anvil/ui/markdown";
import { StatusBadge } from "@anvil/ui/status-badge";
import { Bot, Cog, MessageCircleQuestion } from "lucide-react";
import { stepLook } from "../../flows/looks";
import { duration } from "../../threads/format";
import { AHEAD, names, wentBack, type FlowStep, type Reading, type Stage } from "./flow";

const kinds = { agent: { icon: Bot, word: "Agent" }, automation: { icon: Cog, word: "Automation" }, decision: { icon: MessageCircleQuestion, word: "Decision" } };

export const isUrgent = ({ state }: FlowStep) => state === "failed" || state === "yours" || state === "stuck";

export function Kind({ step, className }: { step: FlowStep; className?: string }) {
  if (!step.kind) return null;
  const { icon: Icon, word } = kinds[step.kind];
  return (
    <span className={names("inline-flex items-center gap-1.5", className ?? "text-xs text-muted-foreground")}>
      <Icon aria-hidden className="size-3 shrink-0" />
      {step.model ?? word}
    </span>
  );
}

export const tookOf = ({ start, end }: { start: number | null; end: number | null }, now: number) => (start === null ? null : duration((end ?? now) - start));

// How a stage stands. The shape, the line around it and the words tell it, never a color.
export function Mark({ stage: { lead }, className }: { stage: Stage; className?: string }) {
  const { icon: Icon, word, busy } = stepLook(lead);
  return (
    <span className={names("inline-flex min-w-0 items-center gap-1.5", AHEAD.includes(lead.state) ? "text-muted-foreground" : "font-medium", className)}>
      <Icon aria-hidden className={names("size-4 shrink-0", busy && "motion-safe:animate-spin")} />
      <span className="truncate">{word}</span>
    </span>
  );
}

// The box around a stage that can be pressed.
export function boxOf({ lead }: Stage, chosen: boolean) {
  const { state } = lead;
  const line = isUrgent(lead) || state === "running" || state === "waiting" ? "border-2 border-foreground" : wentBack(lead) ? "border border-l-4 border-foreground" : "border border-(--line)";
  return names(
    "rounded-md text-left hover:bg-(--card-hover)",
    AHEAD.includes(state) ? "border border-dashed border-(--line)" : `bg-card ${line}`,
    chosen && "outline-2 outline-offset-2 outline-foreground",
  );
}

export function StageDetails({ stage, reading }: { stage: Stage; reading: Reading }) {
  const { lead, steps, label, round } = stage;
  const { icon, word, busy } = stepLook(lead);
  const took = tookOf(stage, reading.now);
  const said = steps.find(wentBack)?.verdict?.feedback;
  return (
    <>
      <div className="grid justify-items-start gap-2 pr-12">
        <h2>{label}</h2>
        <StatusBadge icon={icon} busy={busy} tone={isUrgent(lead) ? "attention" : "neutral"}>{word}</StatusBadge>
      </div>
      <Facts
        items={[
          { label: "Round", value: round },
          { label: "Done by", value: <Kind step={lead} className="text-sm" /> },
          ...(took ? [{ label: stage.end === null ? "Going for" : "Took", value: took }] : []),
          ...steps.flatMap(({ label: name, summary, verdict }) => (summary && !verdict?.feedback ? [{ label: steps.length > 1 ? name.replace(/ · round \d+$/, "") : "Result", value: summary.replace(/[*`]/g, "") }] : [])),
        ]}
      />
      {lead.state === "failed" && reading.flow.failure && <p className="whitespace-pre-wrap">{reading.flow.failure.reason}</p>}
      {said && (
        <section aria-label="Why it went back" className="grid gap-1">
          <h3>Why it went back</h3>
          <Markdown>{said}</Markdown>
        </section>
      )}
    </>
  );
}
