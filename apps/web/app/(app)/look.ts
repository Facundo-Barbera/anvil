import { useEffect, useRef } from "react";
import type { Asked, Look } from "@/lib/look";
import { LOST_READ_MS, read } from "./ask";

// How late a change of state can show up.
const MARKS_MS = 5_000;
const LONGEST_PAUSE_MS = 30_000;


type Watch = {
  ask: () => Asked;
  // Null when anvil did not answer. What was asked is there too, because the page may show something else by now.
  hear: (look: Look | null, asked: Asked) => void;
  // For who has to know sooner than that.
  pace?: () => number;
};

const watches = new Set<Watch>();
let timer: ReturnType<typeof setTimeout> | undefined;
let asking = false;
let marksAt = 0;
let failures = 0;

// What every open page asks all the time. It also keeps the session of the page alive.
async function askLook(asked: Asked) {
  const query = new URLSearchParams(Object.entries(asked).flatMap(([name, value]) => (value === undefined ? [] : [[name, String(value)]])));
  const answer = await read<Look>(`/api/look?${query}`, AbortSignal.timeout(LOST_READ_MS));
  return answer?.data ?? null;
}

async function look() {
  clearTimeout(timer);
  if (asking || document.hidden || !watches.size) return;
  asking = true;
  const from = Date.now();
  const marks = from - marksAt >= MARKS_MS;
  if (marks) marksAt = from;
  const asked: Asked = Object.assign(marks ? { marks: true } : {}, ...[...watches].map(({ ask }) => ask()));
  const answer = await askLook(asked);
  asking = false;
  failures = answer ? 0 : failures + 1;
  for (const { hear } of [...watches]) hear(answer, asked);
  // A slow anvil is asked less, and one that does not answer less and less.
  const took = Date.now() - from;
  const next = Math.min(marksAt + MARKS_MS, ...[...watches].flatMap(({ pace }) => (pace ? from + pace() : []))) - Date.now();
  clearTimeout(timer);
  timer = setTimeout(look, Math.max(next, took > 1_000 ? took : 0, failures && Math.min(LONGEST_PAUSE_MS, 1_000 * 2 ** failures)));
}

// Asks at once, for a page that just changed. What changes together asks together, and with a question on its way the
// next one follows it.
export function lookNow() {
  marksAt = 0;
  if (asking) return;
  clearTimeout(timer);
  timer = setTimeout(look);
}

const back = () => document.hidden || lookNow();

// One question for everything that an open page shows, while somebody looks at it. A page in the background asks
// nothing here, see news.ts, and catches up in the moment it is seen again.
export function useLook(watch: Watch | null) {
  const latest = useRef(watch);
  useEffect(() => {
    latest.current = watch;
  });
  const on = watch !== null;
  useEffect(() => {
    if (!on) return;
    const mine: Watch = {
      ask: () => latest.current?.ask() ?? {},
      hear: (answer, asked) => latest.current?.hear(answer, asked),
      pace: () => latest.current?.pace?.() ?? MARKS_MS,
    };
    if (!watches.size) document.addEventListener("visibilitychange", back);
    watches.add(mine);
    lookNow();
    return () => {
      watches.delete(mine);
      if (!watches.size) document.removeEventListener("visibilitychange", back);
    };
  }, [on]);
}
