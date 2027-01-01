import type { ActionResult } from "./action-dialog";

// Without an answer by then a request was lost, and it is sent once more. One that is only slow is waited for: anvil
// finishes it anyway, so asking again makes a slow moment last for everyone, and a change that arrives twice takes back
// what was done after it.
const LOST_MS = 30_000;
// For a read that costs little and that a person waits for. anvil itself gives up a question to the database after 10 s,
// so its answer comes first and the same question is not asked twice at once.
export const LOST_READ_MS = 12_000;
const LOST_TRIES = 3;
// One that failed did nothing or can be done again, so it is sent again for 8 s, each time after twice the pause. Several
// failures in a row can come from one short moment, and must not take back what a person did.
const FAILED_TRIES = 6;
const FIRST_PAUSE_MS = 250;
// A failure that took long came from an anvil that is slow. It gets as much time before the next question, up to this.
const SLOW_PAUSE_MS = 5_000;
// The browser finishes a request of this size also when its page closes.
const KEEPS_ALIVE = 60_000;

// The session ended. The server knows where to go from here, and nobody waits for an answer any more.
async function leftOut(response: Response | null) {
  if (!response || (!response.redirected && response.status !== 401)) return;
  location.reload();
  await new Promise(() => {});
}

// `mark` says which state of a list the answer is, see look.ts.
export async function read<T>(path: string, signal?: AbortSignal): Promise<{ data: T | null; mark?: string | null } | null> {
  const response = await fetch(path, { cache: "no-store", signal }).catch(() => null);
  await leftOut(response);
  if (response?.status === 404) return { data: null };
  const data = response?.ok ? await response.json().catch(() => null) : null;
  return data && { data, mark: response!.headers.get("x-anvil-mark") };
}

// One request that fails would leave a person in front of an empty thread until the next look, 10 s later.
// With `ends`, it also ends when the last try was lost. A change that may still arrive goes on waiting for its answer.
function surely<T>(ask: () => Promise<T | null>, lostAfter = LOST_MS, ends = false) {
  return new Promise<T | null>((resolve) => {
    let [lost, failed] = [0, 0];
    const next = () => {
      const since = Date.now();
      const patience = setTimeout(() => {
        lost += 1;
        if (lost < LOST_TRIES) next();
        else if (ends) resolve(null);
      }, lostAfter);
      void ask().then((answer) => {
        clearTimeout(patience);
        if (answer) return resolve(answer);
        failed += 1;
        if (failed === FAILED_TRIES) resolve(null);
        else setTimeout(next, Math.max(FIRST_PAUSE_MS * 2 ** (failed - 1), Math.min(Date.now() - since, SLOW_PAUSE_MS)));
      });
    };
    next();
  });
}

// Always ends, so that a page never waits for a question that nobody asks any more.
// `missed` hears of each time that did not work, while it still goes on.
export const readSurely = <T>(path: string, lostAfter = LOST_MS, missed?: () => void) =>
  surely(
    async () => {
      const answer = await read<T>(path);
      if (!answer) missed?.();
      return answer;
    },
    lostAfter,
    true,
  );

// Asks while somebody looks at the page. A slow answer is waited for, so that questions do not pile up behind it, but
// one that was lost does not end the asking. After a slow answer it rests for as long as that took, so that all open pages
// together ask less while anvil is slow, and as before when it is not.
export function every(ms: number, ask: () => Promise<unknown>, lostAfter = LOST_MS) {
  let waitsFor: { since: number } | null = null;
  let restsUntil = 0;
  const look = async () => {
    if (document.hidden || Date.now() < restsUntil || (waitsFor && Date.now() - waitsFor.since < lostAfter)) return;
    const mine = (waitsFor = { since: Date.now() });
    await ask().finally(() => {
      const took = Date.now() - mine.since;
      if (took > ms / 2) restsUntil = Date.now() + took;
      if (waitsFor === mine) waitsFor = null;
    });
  };
  const timer = setInterval(look, ms);
  document.addEventListener("visibilitychange", look);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", look);
  };
}

type Posted<T> = { data: T } | { error: string };

// Everything that is posted this way can arrive twice and still happens once.
export async function post<T>(path: string, value: unknown): Promise<Posted<T>> {
  const body = JSON.stringify(value);
  const answer = await surely<Posted<T>>(async () => {
    const response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: body.length < KEEPS_ALIVE,
    }).catch(() => null);
    await leftOut(response);
    if (!response) return null;
    const data = await response.json().catch(() => null);
    if (response.ok) return { data };
    return response.status === 409 ? { error: String(data?.message) } : null;
  });
  return answer ?? { error: "anvil could not be reached. Try again." };
}

// What a person asked of a thread and anvil did not confirm yet. It is in the browser until then, so that closing the
// page does not lose it.
export type Errand = { key: string; thread: string; at: number; body: { action: "start" | "send" | "stop" | "cancel" | "place" | "account"; message?: string; [field: string]: unknown } };

const KEY = "anvil.outbox";
// A stop, or a place in the list, was meant for the thread of that moment, and not for what it does much later.
const MOMENT_MS = 5 * 60_000;

function kept(): Errand[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]") as Errand[];
  } catch {
    return [];
  }
}

function keep(errands: Errand[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(errands));
  } catch {
    // It is still sent, as long as the page is open.
  }
}

const forget = (key: string) => keep(kept().filter((errand) => errand.key !== key));

const stops = ({ body }: Errand) => body.action === "stop" || body.action === "cancel";

export const leftErrands = () => kept().filter((errand) => !(stops(errand) || errand.body.action === "place") || Date.now() - errand.at < MOMENT_MS);

export async function run(errand: Errand): Promise<ActionResult> {
  const { key, thread, body } = errand;
  const path = body.action === "start" ? "/api/threads" : `/api/threads/${encodeURIComponent(thread)}`;
  const answer = await post(path, body);
  const error = "error" in answer ? answer.error : undefined;
  // A thread that could not begin stays until it does or is taken back. Other words go back to where they were written.
  if (!error || body.action !== "start") forget(key);
  return { error };
}

// Kept from now on, and sent when its turn comes.
export function errand(thread: string, body: Errand["body"], key: string = crypto.randomUUID()) {
  const mine = { key, thread, at: Date.now(), body };
  keep([...kept().filter((other) => other.key !== key), mine]);
  return () => run(mine);
}

// Gives back everything that was written to a thread that never began.
export function takeBack(thread: string) {
  const mine = kept().filter((other) => other.thread === thread);
  keep(kept().filter((other) => other.thread !== thread));
  return mine.flatMap(({ body }) => body.message ?? []).join("\n\n");
}
