import { Activity, AlarmClock, Archive, Ban, Check, CircleSlash, Clock, GitMerge, Hourglass, LoaderCircle, OctagonX, Pause, Pin, Square, TimerOff, TriangleAlert, type LucideIcon } from "lucide-react";
import type { ThreadSummary } from "@/lib/delegation/sources";
import { Elapsed } from "../elapsed";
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

// How many files of a conflict have room next to a thread. Its page says all of them.
const NAMED = 3;

function stateOf({ state, stopped, waitingFor, silentMs, notAchieved, notPushed, conflict, noRoom, outOfLimit }: ThreadSummary): Look {
  if (stopped) return { icon: Square, word: "Stopped", short: "Stopped" };
  if (silentMs !== null) return { icon: Activity, word: "Running, no answer", short: "No answer" };
  if (notAchieved) return { icon: CircleSlash, word: "Ended, not achieved", short: "Not achieved" };
  if (notPushed) return { icon: TriangleAlert, word: "Done, not pushed", short: "Not pushed" };
  if (state === "failed" && conflict) {
    const more = conflict.length - NAMED;
    const files = `${conflict.slice(0, NAMED).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
    return { icon: GitMerge, word: `Not delivered: conflict${files && ` in ${files}`}`, short: "Not delivered" };
  }
  if (state === "running") return looks.running;
  if (outOfLimit) return { icon: Hourglass, word: `Waiting, ${outOfLimit.name} is out of limit`, short: "Out of limit" };
  if (noRoom) return { icon: Hourglass, word: "Waiting for room in AWS", short: "No room" };
  return waitingFor ? { ...looks.waiting, word: `Waiting for ${waitingFor}` } : looks[state];
}

// What stands still keeps the word that says why, such as that AWS has no room.
export function lookOf(thread: ThreadSummary): Look {
  const look = stateOf(thread);
  return thread.stalledSince && thread.silentMs === null ? { icon: TimerOff, word: `${look.word}, no progress`, short: "No progress" } : look;
}

export function StateLabel({ thread }: { thread: ThreadSummary }) {
  const { word, icon: Icon, busy } = lookOf(thread);
  const turn = thread.turns.at(-1);
  return (
    <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
      <Icon aria-hidden className={`size-3.5 shrink-0 ${busy ? "motion-safe:animate-spin" : ""}`} />
      <span>
        {word}
        {thread.stalledSince && thread.silentMs === null && <> for <Elapsed from={thread.stalledSince} /></>}
        {busy && turn?.ms === null && <>, <Elapsed from={turn.startedAt} /></>}
      </span>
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
