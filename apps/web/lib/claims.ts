import type { SignInMethod } from "@anvil/protocol";
import { findPerson } from "@anvil/server/people";
import { accessIn, endOf, openedBy, RENEWED_MS } from "./cognito/session";
import type { CookieJar } from "./cookie-jar";

// What a check found out counts for so long. Who has no row in people any more is out after that.
const KEPT_MS = 10 * 60_000;
const MOST = 100;

// A session of somebody in people, and how and when it began, in seconds.
export type Claims = { sub: string; email?: string; isTest: boolean; method: SignInMethod; at: number };

// A person sees after this that the sign-in service or the database is not answering.
const ANSWERS_WITHIN_MS = 12_000;
// How long somebody who is already known waits for a new check before the earlier one counts, and until the next one.
const PATIENCE_MS = 2_000;
const LOOKS_AGAIN_MS = 30_000;

// It was not possible to find out whose session it is. That says nothing about the session, so nobody is signed out for it.
class SessionUnknown extends Error {
  override name = "SessionUnknown";
}

type Known = { claims: Claims; until: number; endsAt: number };
const kept = new Map<string, Known>();

const personOf = (id: string) =>
  findPerson(id).catch((error: unknown) => {
    throw new SessionUnknown(error instanceof Error ? error.message : "Loading the person of a session failed");
  });

// Nothing for what is no session, or one of somebody without a row in people.
async function claimsFrom(jar: CookieJar): Promise<Claims | undefined> {
  const opened = await openedBy(jar).catch((error: unknown) => {
    throw new SessionUnknown(`Checking a session failed: ${error instanceof Error ? error.name : "unknown"}`);
  });
  if (!opened) return undefined;
  const { id, method, at } = opened;
  const person = await personOf(id);
  return person ? { sub: id, email: person.email ?? undefined, isTest: person.is_test, method, at } : undefined;
}

async function check(session: string, jar: CookieJar) {
  const now = Date.now();
  const claims = await claimsFrom(jar);
  const endsAt = endOf(session) - RENEWED_MS;
  kept.delete(session);
  if (claims && endsAt > now) {
    if (kept.size >= MOST) kept.clear();
    kept.set(session, { claims, endsAt, until: Math.min(now + KEPT_MS, endsAt) });
  }
  return claims;
}

async function inTime<T>(work: Promise<T>, ms: number) {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SessionUnknown(`Checking a session took more than ${ms / 1000} s`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

// Who a session belongs to. Checking its signature costs more than everything else that a small question does, so a session
// that was checked is known by its token for a while. One that is
// renewed on the way is kept in the jar. Throws SessionUnknown when nobody can say.
export async function claimsOf(jar: CookieJar) {
  const session = accessIn(jar);
  if (!session) return undefined;
  const known = kept.get(session);
  const now = Date.now();
  if (known && known.until > now) return known.claims;
  if (!known || known.endsAt <= now) return inTime(check(session, jar), ANSWERS_WITHIN_MS);
  // Meanwhile, and when the check fails, the earlier one counts, but never longer than the session.
  known.until = Math.min(now + LOOKS_AGAIN_MS, known.endsAt);
  try {
    return await inTime(check(session, jar), PATIENCE_MS);
  } catch (error) {
    if (!(error instanceof SessionUnknown)) throw error;
    console.warn(`${error.message}. Its earlier check counts`);
    return known.claims;
  }
}
