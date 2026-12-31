import { Activity, AlarmClock, Archive, Ban, Check, Clock, Hourglass, LoaderCircle, OctagonX, Pause, Pin, Square, TriangleAlert, type LucideIcon } from "lucide-react";
import type { ThreadSummary } from "@/lib/delegation/sources";
import { duration } from "./format";
import { until } from "./place";

// Each state has a shape of its own, because the list shows only the icon and colors are not for everyone. `short` is
// for where there is room for a word.
type Look = { icon: LucideIcon; word: string; short: string; busy?: boolean };

const looks: Record<ThreadSummary["state"], Look> = {
  queued: { icon: Clock, word: "Starting", short: "Starting" },
  running: { icon: LoaderCircle, word: "Running", short: "Running", busy: true },
  waiting: { icon: Pause, word: "Waiting", short: "Waiting" },
  done: { icon: Check, word: "Done", short: "Done" },
  failed: { icon: OctagonX, word: "Failed", short: "Failed" },
  canceled: { icon: Ban, word: "Canceled", short: "Canceled" },
};

export function lookOf({ state, stopped, waitingFor, silentMs, notPushed, turns, startSeconds, noRoom }: ThreadSummary): Look {
  if (stopped) return { icon: Square, word: "Stopped", short: "Stopped" };
  if (silentMs !== null) return { icon: Activity, word: "Running, no answer", short: "No answer" };
  if (notPushed) return { icon: TriangleAlert, word: "Done, not pushed", short: "Not pushed" };
  if (state === "running") return { ...looks.running, word: `Running, ${duration(turns.at(-1)?.ms ?? 0)}` };
  if (noRoom) return { icon: Hourglass, word: "Waiting for room in AWS", short: "No room" };
  if (startSeconds !== null) return { ...looks.queued, word: `Starting, about ${startSeconds} s` };
  return waitingFor ? { ...looks.waiting, word: `Waiting for ${waitingFor}` } : looks[state];
}

const mark = "inline-flex items-center gap-1.5 font-medium text-foreground";

export function StateLabel({ thread }: { thread: ThreadSummary }) {
  const { word, icon: Icon } = lookOf(thread);
  return (
    <span className={mark}>
      <Icon aria-hidden className="size-3.5 shrink-0" />
      {word}
    </span>
  );
}

// Without times, for a page that does not count them.
export function StateMark({ thread }: { thread: ThreadSummary }) {
  const { short, icon: Icon, busy } = lookOf(thread);
  return (
    <span className={`${mark} text-sm`}>
      <Icon aria-hidden className={`size-4 shrink-0 ${busy ? "motion-safe:animate-spin" : ""}`} />
      {short}
    </span>
  );
}

// Where it is in the list, if it is not where every thread is.
export function PlaceLabel({ thread: { settledAt, snoozedUntil, pinned } }: { thread: ThreadSummary }) {
  if (!settledAt && !snoozedUntil && !pinned) return null;
  const Icon = settledAt ? Archive : snoozedUntil ? AlarmClock : Pin;
  return (
    <span className="inline-flex items-center gap-1.5">
      <Icon aria-hidden className="size-3.5 shrink-0" />
      {settledAt ? "Settled" : snoozedUntil ? `Snoozed until ${until(snoozedUntil)}` : "Pinned"}
    </span>
  );
}
