import "server-only";
import { timed } from "../timing";
import { tellTrouble } from "../trouble";

// The library waits 1, 2 and 4 s before it repeats a read that failed. A connection that broke while nothing was
// asked works again at once, so this repeats it first, without a person noticing.
const PAUSES = [0, 50, 250];
// Nothing else ends the waiting before 5 minutes. A question to the database that was not answered by now is given up
// and never repeated here: the database goes on with it, also past its own limit of 8 s when it waits for its disk or its
// memory, so asking again makes a slow moment longer for everyone. Whoever asked decides when to ask again.
const LOST_MS = 10_000;
// The keys that check a session come from the sign-in service, cost nothing, and every request can wait for them.
const LOST_TRIES = 2;
// A sign-in is not repeated either: its code works once.
const SIGN_IN_MS = 20_000;

// A question takes well under a second. One this slow is something that a person notices.
const SLOW_MS = 3_000;

const isSignIn = (input: RequestInfo | URL) => pathOf(input).startsWith("/auth/");

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const pathOf = (input: RequestInfo | URL) => new URL(input instanceof Request ? input.url : input).pathname;

// Null when the answer did not begin in time. The connection is closed then, so the next try gets another one.
async function begun(input: RequestInfo | URL, init?: RequestInit, within = LOST_MS) {
  const lost = new AbortController();
  const patience = setTimeout(() => lost.abort(), within);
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
      if (!isSignIn(input) || lost === LOST_TRIES) return noAnswer(input);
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

// Each question that the database has at the same moment as others takes a process of its own there, and with more than about 15
// the server has no memory left and stands still: on 2027-01-01 it did with 18. So a page or a flow that asks many things at
// once asks two at a time, and the next one as soon as one is answered, which takes some 50 ms. AWS has an instance of its own for
// each call, so there it is one. One that waited for a second is asked anyway, so that nothing hangs behind a question without an
// answer.
const AT_ONCE = process.env.AWS_LAMBDA_FUNCTION_NAME ? 1 : 2;
const TURN_MS = 1_000;
let asking = 0;
const queue = new Set<() => void>();

async function myTurn() {
  if (asking >= AT_ONCE) {
    await new Promise<void>((resolve) => {
      const go = () => {
        clearTimeout(patience);
        queue.delete(go);
        resolve();
      };
      const patience = setTimeout(go, TURN_MS);
      queue.add(go);
    });
  }
  asking += 1;
}

function nextTurn() {
  asking -= 1;
  const [next] = queue;
  if (asking < AT_ONCE) next?.();
}

async function asked(input: RequestInfo | URL, init?: RequestInit) {
  if (["GET", "HEAD"].includes(init?.method ?? "GET")) return read(input, init);
  if (init && typeof init.body === "string" && String(input).includes("grant_type=refresh_token")) return renew(input, init, init.body);
  if (isSignIn(input)) return (await begun(input, init, SIGN_IN_MS)) ?? noAnswer(input);
  return fetch(input, init);
}

export async function supabaseFetch(input: RequestInfo | URL, init?: RequestInit) {
  const queues = pathOf(input).startsWith("/rest/");
  if (queues) await myTurn();
  const from = performance.now();
  let failed = true;
  try {
    const response = await asked(input, init);
    failed = response.status >= 500;
    return response;
  } finally {
    if (queues) nextTurn();
    const ms = performance.now() - from;
    timed.call(ms);
    if (!init?.signal?.aborted && (failed || ms > SLOW_MS)) tellTrouble();
  }
}
