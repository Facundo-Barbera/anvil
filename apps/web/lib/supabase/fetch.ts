import "server-only";
import { timed } from "@/lib/timing";

// The library waits 1, 2 and 4 s before it repeats a read that failed. A connection that broke while nothing was
// asked works again at once, so this repeats it first, without a person noticing.
const PAUSES = [0, 50, 250];
// A read without an answer by then is asked for again. The last one waits for as long as it takes.
const PATIENCE = 2_000;
const BUSY = [503, 520];

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const pathOf = (input: RequestInfo | URL) => new URL(input instanceof Request ? input.url : input).pathname;

async function read(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const path = pathOf(input);
  for (const wait of PAUSES) {
    const late = new AbortController();
    const timer = setTimeout(() => late.abort(), PATIENCE);
    const signal = init?.signal ? AbortSignal.any([init.signal, late.signal]) : late.signal;
    const response = await fetch(input, { ...init, signal }).catch((error: unknown) => {
      if (init?.signal?.aborted) throw error;
      const cause = error instanceof Error ? ((error.cause as { code?: string } | undefined)?.code ?? error.name) : "unknown";
      console.warn(`Asked again for ${path}: ${late.signal.aborted ? "no answer" : cause}`);
      return null;
    });
    clearTimeout(timer);
    if (response && !BUSY.includes(response.status)) return response;
    if (response) console.warn(`Asked again for ${path}: ${response.status}`);
    timed.again();
    await pause(wait);
  }
  return fetch(input, init);
}

// The session of a person with several tabs open is due in all of them at once, and the sign-in service renews it for
// one request after the other. The first one asks, and the others get the same answer.
const KEPT = 10_000;
const renewals = new Map<string, Promise<Response>>();

function renew(input: RequestInfo | URL, init: RequestInit, token: string) {
  const known = renewals.get(token);
  if (known) return known.then((response) => response.clone());
  const asked = fetch(input, init);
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
