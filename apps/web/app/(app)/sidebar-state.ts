"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ThreadSummary } from "@/lib/delegation/sources";

const KEY = "anvil.sidebar";

// What this browser remembers: which groups are open, and whether the details of a thread are. `seen` is from when it
// also remembered which results were opened.
type Saved = { seen?: Record<string, string>; open: Record<string, boolean>; details?: boolean };

const nothing: Saved = { open: {} };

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

// Whether the sidebar is put away is a cookie, because the server draws the page with it. It is written again on each
// load, as some browsers keep a cookie of a script for a week.
export function useCollapsed(left: boolean) {
  const [collapsed, setCollapsed] = useState(left);
  useEffect(() => {
    document.cookie = `sidebar=${collapsed ? "collapsed" : "open"}; path=/; max-age=31536000; samesite=lax; secure`;
  }, [collapsed]);
  return [collapsed, setCollapsed] as const;
}

export const setOpen = (group: string, open: boolean) => save({ open: { ...parse(read()).open, [group]: open } });

export const setDetails = (details: boolean) => save({ details });

// The results that were opened here before anvil itself remembered it. It is asked once.
export function takeSeen(threads: ThreadSummary[]) {
  const { seen } = parse(read());
  if (!seen) return [];
  save({ seen: undefined });
  return threads.filter(({ id, unread, updatedAt }) => unread && seen[id] === updatedAt);
}
