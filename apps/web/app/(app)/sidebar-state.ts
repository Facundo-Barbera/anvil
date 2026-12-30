"use client";

import { useMemo, useSyncExternalStore } from "react";
import type { ThreadSummary } from "@/lib/delegation/sources";

const KEY = "anvil.sidebar";

// What this browser remembers: when it first came here, which results were opened, which groups are open, and
// whether the details of a thread are.
type Saved = { since?: string; seen: Record<string, string>; open: Record<string, boolean>; details?: boolean };

const nothing: Saved = { seen: {}, open: {} };

function read() {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

function parse(raw: string | null): Saved {
  try {
    return { ...nothing, ...JSON.parse(raw ?? "{}") };
  } catch {
    return nothing;
  }
}

function save(change: Partial<Saved>) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...parse(read()), ...change }));
    dispatchEvent(new StorageEvent("storage", { key: KEY }));
  } catch {
    return;
  }
}

function subscribe(changed: () => void) {
  addEventListener("storage", changed);
  return () => removeEventListener("storage", changed);
}

export function useSidebarState() {
  const raw = useSyncExternalStore(subscribe, read, () => null);
  return useMemo(() => parse(raw), [raw]);
}

export const setOpen = (group: string, open: boolean) => save({ open: { ...parse(read()).open, [group]: open } });

export const setDetails = (details: boolean) => save({ details });

export function visit(threads: ThreadSummary[], current?: ThreadSummary) {
  const { since, seen } = parse(read());
  if (!since) save({ since: new Date().toISOString() });
  if (!current || seen[current.id] === current.updatedAt) return;
  const known = threads.flatMap(({ id }) => (seen[id] ? [[id, seen[id]]] : []));
  save({ seen: { ...Object.fromEntries(known), [current.id]: current.updatedAt } });
}
