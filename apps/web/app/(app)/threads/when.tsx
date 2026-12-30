"use client";

import { useSyncExternalStore } from "react";

const MINUTE = 60_000;
const DAY = 1440;

const never = () => () => {};

function everyMinute(tick: () => void) {
  const timer = setInterval(tick, MINUTE);
  return () => clearInterval(timer);
}

const full = (at: string, timeZone?: string) =>
  new Date(at).toLocaleString("en-GB", { dateStyle: "long", timeStyle: "long", timeZone });

function calendar(at: string, clock: boolean) {
  const [date, now] = [new Date(at), new Date()];
  const time: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" };
  if (clock && date.toDateString() === now.toDateString()) return date.toLocaleTimeString("en-GB", time);
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    ...(sameYear ? clock && time : { year: "numeric" }),
  });
}

function ago(at: string) {
  const minutes = Math.floor((Date.now() - Date.parse(at)) / MINUTE);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < DAY) return `${Math.floor(minutes / 60)} h ago`;
  const days = Math.floor(minutes / DAY);
  return days < 7 ? `${days} ${days === 1 ? "day" : "days"} ago` : calendar(at, false);
}

export function dayOf(at: string) {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / (DAY * MINUTE));
  if (days < 2) return days < 1 ? "Today" : "Yesterday";
  return new Date(at).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short" });
}

const short = (at: string) => ago(at).replace("just ", "").replace(" ago", "");

export function When({ at, show = "ago" }: { at: string; show?: "ago" | "short" | "clock" | "day" }) {
  const text = useSyncExternalStore(
    everyMinute,
    () => (show === "ago" ? ago(at) : show === "short" ? short(at) : calendar(at, show === "clock")),
    () => (show === "day" ? calendar(at, false) : show === "short" ? short(at) : ago(at)),
  );
  const title = useSyncExternalStore(
    never,
    () => full(at),
    () => full(at, "UTC"),
  );
  return (
    <time dateTime={new Date(at).toISOString()} title={title} className="whitespace-nowrap" suppressHydrationWarning>
      {text}
    </time>
  );
}
