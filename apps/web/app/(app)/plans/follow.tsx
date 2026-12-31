"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { useThreads } from "../thread-store";
import { StateMark } from "../threads/state-label";

// How long it works grows without any other change.
const WORK_MS = 60_000;

// The server wrote this page for these versions of the threads. It is written again when one of them moves on.
export function Follow({ id, versions }: { id?: string; versions: Record<string, number> }) {
  const router = useRouter();
  const { threads } = useThreads();
  const planned = threads.filter((thread) => (id ? thread.id === id : thread.latestPlan !== null));
  const newer = planned
    .filter((thread) => thread.version > (versions[thread.id] ?? 0))
    .map((thread) => `${thread.id}:${thread.version}`)
    .join();
  const working = id !== undefined && planned.some(({ state }) => state === "running");

  useEffect(() => {
    if (newer) router.refresh();
  }, [newer, router]);
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => {
      if (!document.hidden) router.refresh();
    }, WORK_MS);
    return () => clearInterval(timer);
  }, [working, router]);
  return null;
}

export function WorkState({ id }: { id: string }) {
  const thread = useThreads().threads.find((item) => item.id === id);
  return thread ? <StateMark thread={thread} /> : null;
}
