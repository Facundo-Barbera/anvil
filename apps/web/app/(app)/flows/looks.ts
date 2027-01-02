import { Ban, Bot, Check, CircleDashed, CircleHelp, CircleSlash, Clock, Hourglass, LoaderCircle, MessageCircleQuestion, OctagonX, TimerOff, Undo2, Unplug, type LucideIcon } from "lucide-react";
import { forYou, type Step, type StepState } from "@anvil/server/recipes/steps";
import type { RunSummary } from "@/lib/recipes/view";

// Each state has a shape and words of its own. Colors are not for everyone.
type Look = { icon: LucideIcon; word: string; busy?: boolean };

const looks: Record<StepState, Look> = {
  pending: { icon: CircleDashed, word: "Not started" },
  starting: { icon: Clock, word: "Starting" },
  running: { icon: LoaderCircle, word: "Running", busy: true },
  waiting: { icon: Hourglass, word: "Waiting for GitHub" },
  stuck: { icon: Unplug, word: "Stuck" },
  yours: { icon: MessageCircleQuestion, word: "Needs you" },
  bot: { icon: Bot, word: "Waiting for a bot" },
  done: { icon: Check, word: "Done" },
  failed: { icon: OctagonX, word: "Failed" },
  canceled: { icon: Ban, word: "Canceled" },
  skipped: { icon: CircleSlash, word: "Skipped" },
};

// Whoever it waits for is named, unless it is the person who reads. What a gate said wins over how its step ended, because
// one that sends the work back is done as well.
export function stepLook({ state, waitsFor, verdict }: Pick<Step, "state" | "waitsFor" | "verdict">): Look {
  if (state === "bot" && waitsFor) return { ...looks.bot, word: `Waiting for ${waitsFor}` };
  if (state === "done" && verdict) {
    if (verdict.unverified) return { icon: CircleHelp, word: "Could not check" };
    return verdict.passed ? { ...looks.done, word: "Passed" } : { icon: Undo2, word: "Did not pass" };
  }
  return looks[state];
}

export function runLook({ state, asks, plans, stuck, stalledSince }: Pick<RunSummary, "state" | "asks" | "plans" | "stuck" | "stalledSince">): Look {
  if (asks.some(forYou) || plans.length) return looks.yours;
  if (asks.length) return stepLook({ state: "bot", waitsFor: asks[0].waitsFor });
  if (stuck) return looks.stuck;
  if (stalledSince) return { icon: TimerOff, word: "No progress" };
  return state === "queued" ? { ...looks.starting, word: "Queued" } : looks[state];
}
