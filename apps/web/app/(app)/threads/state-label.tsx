import { StatusBadge } from "@anvil/ui/status-badge";
import { Activity, Ban, Check, CircleX, Clock, Hourglass, LoaderCircle, Pause, TriangleAlert } from "lucide-react";
import type { ComponentProps } from "react";
import type { ThreadSummary } from "@/lib/delegation/sources";
import { duration } from "./format";

type Look = { word: string; busy?: boolean } & Pick<ComponentProps<typeof StatusBadge>, "icon" | "tone">;

const looks: Record<ThreadSummary["state"], Look> = {
  queued: { word: "Starting", icon: Clock, tone: "pending" },
  running: { word: "Running", icon: LoaderCircle, busy: true },
  waiting: { word: "Waiting", icon: Pause, tone: "attention" },
  done: { word: "Done", icon: Check },
  failed: { word: "Failed", icon: CircleX, tone: "problem" },
  canceled: { word: "Canceled", icon: Ban, tone: "closed" },
};

export function lookOf({ state, waitingFor, silentMs, notPushed, turns, startSeconds, noRoom }: ThreadSummary): Look {
  if (silentMs !== null) return { word: "Running, no answer", icon: Activity, tone: "problem" };
  if (notPushed) return { word: "Done, not pushed", icon: TriangleAlert, tone: "problem" };
  if (state === "running") return { ...looks.running, word: `Running, ${duration(turns.at(-1)?.ms ?? 0)}` };
  if (noRoom) return { ...looks.queued, word: "Waiting for room in AWS", icon: Hourglass };
  if (startSeconds !== null) return { ...looks.queued, word: `Starting, about ${startSeconds} s` };
  return waitingFor ? { ...looks.waiting, word: `Waiting for ${waitingFor}` } : looks[state];
}

export function StateLabel({ thread }: { thread: ThreadSummary }) {
  const { word, icon, tone } = lookOf(thread);
  return (
    <StatusBadge icon={icon} tone={tone}>
      {word}
    </StatusBadge>
  );
}
