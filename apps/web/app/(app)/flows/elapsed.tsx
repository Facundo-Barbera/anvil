"use client";

import { useSyncExternalStore } from "react";
import { duration } from "../threads/format";

function everySecond(tick: () => void) {
  const timer = setInterval(tick, 1000);
  return () => clearInterval(timer);
}

const never = () => () => {};
const second = () => Math.floor(Date.now() / 1000);

// How long something took, or has taken so far.
export function Elapsed({ from, to }: { from: string; to: string | null }) {
  const now = useSyncExternalStore(to ? never : everySecond, second, second);
  return duration(Math.max(0, (to ? Date.parse(to) : now * 1000) - Date.parse(from)));
}
