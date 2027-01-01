import { Ban, Bot, Check, CircleDashed, CircleSlash, Clock, Hourglass, LoaderCircle, MessageCircleQuestion, OctagonX, Unplug, type LucideIcon } from "lucide-react";
import { forYou, type StepState } from "@anvil/server/recipes/steps";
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

// Whoever it waits for is named, unless it is the person who reads.
export const stepLook = (state: StepState, waitsFor?: string | null): Look =>
  state === "bot" && waitsFor ? { ...looks.bot, word: `Waiting for ${waitsFor}` } : looks[state];

export function runLook({ state, asks, plans, stuck }: Pick<RunSummary, "state" | "asks" | "plans" | "stuck">): Look {
  if (asks.some(forYou) || plans.length) return looks.yours;
  if (asks.length) return stepLook("bot", asks[0].waitsFor);
  if (stuck) return looks.stuck;
  return state === "queued" ? { ...looks.starting, word: "Queued" } : looks[state];
}
