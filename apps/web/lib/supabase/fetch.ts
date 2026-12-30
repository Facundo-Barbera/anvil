import "server-only";
import { timed } from "@/lib/timing";

// The library waits 1, 2 and 4 s before it repeats a read that failed. A connection that broke while nothing was
// asked works again at once, so this repeats it first, without a person noticing. A slow answer is waited for: the
// database finishes a read also when nobody waits for it any more, so asking again only makes it slower for everyone.
const PAUSES = [0, 50, 250];
// Supabase ends a statement after 8 s by default, so an answer that did not even begin by now was lost. Nothing else
// ends the waiting before 5 minutes, and every request can wait here: its session is checked with keys that are read
// again after 10 minutes.
const LOST_MS = 10_000;
const LOST_TRIES = 2;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const pathOf = (input: RequestInfo | URL) => new URL(input instanceof Request ? input.url : input).pathname;

// Null when the answer did not begin in time. The connection is closed then, so the next try gets another one.
async function begun(input: RequestInfo | URL, init?: RequestInit) {
  const lost = new AbortController();
  const patience = setTimeout(() => lost.abort(), LOST_MS);
  try {
    return await fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, lost.signal]) : lost.signal });
  } catch (error) {
    if (lost.signal.aborted && !init?.signal?.aborted) return null;
    throw error;
  } finally {
    clearTimeout(patience);
  }
}

// The libraries take this for a failure, and do not repeat a read of the database because of it.
function noAnswer(input: RequestInfo | URL) {
  console.error(`No answer from ${pathOf(input)}`);
  return Response.json({ message: "Supabase did not answer" }, { status: 504 });
}

async function read(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  let lost = 0;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await begun(input, init);
      if (response) return response;
      lost += 1;
      if (lost === LOST_TRIES) return noAnswer(input);
      console.warn(`Asked again for ${pathOf(input)}: no answer for ${LOST_MS / 1000} s`);
    } catch (error) {
      if (init?.signal?.aborted || attempt >= PAUSES.length) throw error;
      const cause = error instanceof Error ? ((error.cause as { code?: string } | undefined)?.code ?? error.name) : "unknown";
      console.warn(`Asked again for ${pathOf(input)}: ${cause}`);
    }
    timed.again();
    await pause(PAUSES[attempt] ?? 0);
  }
}

// The session of a person with several tabs open is due in all of them at once, and the sign-in service renews it for
// one request after the other. The first one asks, and the others get the same answer.
const KEPT = 10_000;
const renewals = new Map<string, Promise<Response>>();

function renew(input: RequestInfo | URL, init: RequestInit, token: string) {
  const known = renewals.get(token);
  if (known) return known.then((response) => response.clone());
  // The library asks again by itself after a failure.
  const asked = begun(input, init).then((response) => response ?? noAnswer(input));
  renewals.set(token, asked);
  const forget = () => renewals.delete(token);
  asked.then((response) => (response.ok ? void setTimeout(forget, KEPT) : forget()), forget);
  return asked.then((response) => response.clone());
}

export async function supabaseFetch(input: RequestInfo | URL, init?: RequestInit) {
  const from = performance.now();
  try {
    if (["GET", "HEAD"].includes(init?.method ?? "GET")) return await read(input, init);
    if (init && typeof init.body === "string" && String(input).includes("grant_type=refresh_token")) return await renew(input, init, init.body);
    return await fetch(input, init);
  } finally {
    timed.call(performance.now() - from);
  }
}
