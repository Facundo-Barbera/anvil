import { useEffect, useRef } from "react";
import type { Look } from "@/lib/look";
import { openSession, sessionIn } from "@/lib/session-cookie";
import { supabaseConfig } from "@anvil/server/supabase/config";
import { LOST_READ_MS, read } from "./ask";

// How late a change of state can show up.
const MARKS_MS = 5_000;
const LONGEST_PAUSE_MS = 30_000;
// anvil renews a session in its last 90 seconds, and is asked for that once a minute at most: a browser whose clock is
// wrong would never see the end of it.
const RENEW_MS = 60_000;

type Asked = { marks?: true; rehearsals?: true; thread?: string; turn?: number; from?: number; seen?: string; run?: string };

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
let renewedAt = 0;

const cookies = () =>
  document.cookie.split("; ").map((cookie) => ({ name: cookie.slice(0, cookie.indexOf("=")), value: cookie.slice(cookie.indexOf("=") + 1) }));

// A page whose session ended goes away here, see leftOut.
async function renewed() {
  renewedAt = Date.now();
  await read("/api/session", AbortSignal.timeout(LOST_READ_MS));
}

// Asks the database and not the website, whose computing time is limited.
export async function askAsMe<T>(name: string, args: Record<string, unknown>): Promise<T | null> {
  const mine = () => openSession(sessionIn(cookies()));
  if ((mine()?.endsAt ?? 0) - Date.now() < RENEW_MS && Date.now() - renewedAt >= RENEW_MS) await renewed();
  const { url, key } = supabaseConfig();
  const response = await fetch(new URL(`/rest/v1/rpc/${name}`, url), {
    method: "POST",
    cache: "no-store",
    signal: AbortSignal.timeout(LOST_READ_MS),
    headers: { apikey: key, "content-type": "application/json", authorization: `Bearer ${mine()?.token}` },
    body: JSON.stringify(args),
  }).catch(() => null);
  if (response && [401, 403].includes(response.status)) await renewed();
  return response?.ok ? await response.json().catch(() => null) : null;
}

// What every open page asks all the time.
const askLook = ({ marks, rehearsals, thread, turn, from, seen, run }: Asked) =>
  askAsMe<Look>("look_as_me", { p_marks: marks, p_rehearsals: rehearsals, p_thread_id: thread, p_turn: turn, p_from: from, p_seen: seen, p_run_id: run });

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
