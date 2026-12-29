"use client";

import { useSyncExternalStore } from "react";

const never = () => () => {};

function format(at: string, day: boolean, timeZone?: string) {
  return new Date(at).toLocaleString("sv-SE", {
    dateStyle: "short",
    timeStyle: day ? undefined : "short",
    timeZone,
  });
}

export function When({ at, day = false }: { at: string; day?: boolean }) {
  const text = useSyncExternalStore(
    never,
    () => format(at, day),
    () => `${format(at, day, "UTC")} UTC`,
  );
  return <time dateTime={new Date(at).toISOString()}>{text}</time>;
}
