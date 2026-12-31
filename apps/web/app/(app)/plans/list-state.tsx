import { StatusBadge } from "@anvil/ui/status-badge";
import { Ban, Check, CircleCheck, CircleSlash, Clock, LoaderCircle, OctagonX, Pencil, Square, type LucideIcon } from "lucide-react";
import type { ListedPlan, PlanState } from "@/lib/plans/list";

// Each state has a shape and words of its own. Colors are not for everyone.
export const stateNames: Record<PlanState, string> = {
  draft: "Draft",
  waiting: "Waiting for approval",
  approved: "Approved",
  running: "Running",
  finished: "Finished",
};

const icons: Record<PlanState, LucideIcon> = { draft: Pencil, waiting: Clock, approved: CircleCheck, running: LoaderCircle, finished: Check };

const details: Record<NonNullable<ListedPlan["detail"]>, { word: string; icon?: LucideIcon } | null> = {
  reply: { word: "needs your answer" },
  not_approved: { word: "not approved", icon: CircleSlash },
  stopped: { word: "stopped", icon: Square },
  canceled: { word: "canceled", icon: Ban },
  failed: { word: "failed", icon: OctagonX },
  done: null,
};

export function ListState({ plan: { state, detail } }: { plan: ListedPlan }) {
  const more = detail && details[detail];
  const tone = state === "waiting" ? "attention" : detail === "failed" ? "problem" : state === "finished" ? "closed" : "neutral";
  return (
    <StatusBadge icon={more?.icon ?? icons[state]} busy={state === "running"} tone={tone}>
      {stateNames[state]}
      {more && `, ${more.word}`}
    </StatusBadge>
  );
}
