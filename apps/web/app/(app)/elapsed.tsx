"use client";

import { useSyncExternalStore } from "react";
import { duration } from "./threads/format";

function everySecond(tick: () => void) {
  const timer = setInterval(tick, 1000);
  return () => clearInterval(timer);
}

const never = () => () => {};
const second = () => Math.floor(Date.now() / 1000);

// How long something took, or has taken so far. The browser counts, so that nothing is asked for it. `before` is what
// earlier parts of the same work took.
export function Elapsed({ from, to = null, before = 0 }: { from: string; to?: string | null; before?: number }) {
  const now = useSyncExternalStore(to ? never : everySecond, second, second);
  const ms = Math.max(0, (to ? Date.parse(to) : now * 1000) - Date.parse(from));
  return (
    <span className="tabular-nums" suppressHydrationWarning>
      {duration(before + ms, !to)}
    </span>
  );
}
