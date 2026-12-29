import { StatusBadge } from "@anvil/ui/status-badge";
import { Activity, Ban, Check, CircleX, Clock, Pause, Play } from "lucide-react";
import type { ComponentProps } from "react";
import type { ThreadSummary } from "@/lib/delegation/sources";

type Look = { word: string } & Pick<ComponentProps<typeof StatusBadge>, "icon" | "tone">;

const looks: Record<ThreadSummary["state"], Look> = {
  queued: { word: "Starting", icon: Clock, tone: "pending" },
  running: { word: "Running", icon: Play },
  waiting: { word: "Waiting", icon: Pause, tone: "attention" },
  done: { word: "Done", icon: Check },
  failed: { word: "Failed", icon: CircleX, tone: "problem" },
  canceled: { word: "Canceled", icon: Ban, tone: "closed" },
};

export function lookOf({ state, waitingFor, silentMs }: ThreadSummary): Look {
  if (silentMs !== null) return { word: "Running, no answer", icon: Activity, tone: "problem" };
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
