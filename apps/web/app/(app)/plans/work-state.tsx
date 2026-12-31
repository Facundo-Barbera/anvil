"use client";

import { useThreads } from "../thread-store";
import { StateLabel } from "../threads/state-label";

export function WorkState({ id }: { id: string }) {
  const thread = useThreads().threads.find((item) => item.id === id);
  return thread ? <span className="inline-flex text-sm"><StateLabel thread={thread} /></span> : null;
}
