import type { ComponentProps } from "react";
import { Tag } from "@/app/tag";
import type { ThreadSummary } from "@/lib/contracts/pr7";

type Look = { word: string } & Pick<ComponentProps<typeof Tag>, "icon" | "tone">;

const looks: Record<ThreadSummary["state"], Look> = {
  queued: { word: "Queued", icon: "queued" },
  running: { word: "Running", icon: "running" },
  waiting: { word: "Waiting", icon: "waiting" },
  done: { word: "Done", icon: "check" },
  failed: { word: "Failed", icon: "failed", tone: "problem" },
  canceled: { word: "Canceled", icon: "stopped", tone: "closed" },
};

export function StateLabel({ thread }: { thread: ThreadSummary }) {
  const { word, icon, tone } = looks[thread.state];
  if (thread.state === "waiting" && thread.waitingFor) {
    return (
      <Tag icon={icon} tone="attention">
        Waiting for {thread.waitingFor}
      </Tag>
    );
  }
  return (
    <Tag icon={icon} tone={tone}>
      {word}
    </Tag>
  );
}
