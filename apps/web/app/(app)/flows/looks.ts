import { Ban, Check, CircleDashed, Clock, Hourglass, LoaderCircle, MessageCircleQuestion, OctagonX, type LucideIcon } from "lucide-react";
import type { StepState } from "@/lib/recipes/steps";
import type { RunSummary } from "@/lib/recipes/view";

// Each state has a shape and words of its own. Colors are not for everyone.
type Look = { icon: LucideIcon; word: string; busy?: boolean };

const looks: Record<StepState, Look> = {
  pending: { icon: CircleDashed, word: "Not started" },
  starting: { icon: Clock, word: "Starting" },
  running: { icon: LoaderCircle, word: "Running", busy: true },
  waiting: { icon: Hourglass, word: "Waiting for GitHub" },
  yours: { icon: MessageCircleQuestion, word: "Needs you" },
  done: { icon: Check, word: "Done" },
  failed: { icon: OctagonX, word: "Failed" },
  canceled: { icon: Ban, word: "Canceled" },
};

export const stepLook = (state: StepState) => looks[state];

export function runLook({ state, asks, plans }: Pick<RunSummary, "state" | "asks" | "plans">): Look {
  if (asks.length || plans.length) return looks.yours;
  return state === "queued" ? { ...looks.starting, word: "Queued" } : looks[state];
}
