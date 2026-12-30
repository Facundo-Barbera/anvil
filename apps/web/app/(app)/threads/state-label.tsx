import { Activity, Ban, Check, Clock, Hourglass, LoaderCircle, OctagonX, Pause, Square, TriangleAlert, type LucideIcon } from "lucide-react";
import type { ThreadSummary } from "@/lib/delegation/sources";
import { duration } from "./format";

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

export function StateLabel({ thread }: { thread: ThreadSummary }) {
  const { word, icon: Icon } = lookOf(thread);
  return (
    <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
      <Icon aria-hidden className="size-3.5 shrink-0" />
      {word}
    </span>
  );
}
