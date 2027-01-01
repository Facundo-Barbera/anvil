import type { AuthError } from "@supabase/supabase-js";
import type { SignInMethod } from "@anvil/protocol";
import { adminClient } from "@anvil/server/supabase/admin";
import { accessIn, endOf, openedBy } from "./cognito/session";
import { POOL } from "./cognito/switch";
import type { CookieJar } from "./cookie-jar";
import { openSession, sessionIn } from "./session-cookie";
import { clientWith } from "./supabase/server";

// As long as the library keeps the keys that sign sessions, so that a key that is no longer good ends here as soon as there.
const KEPT_MS = 10 * 60_000;
// The library renews a session in its last 90 seconds, and has to be asked then.
const RENEWED_MS = 2 * 60_000;
const MOST = 100;

// A session of somebody in people, and the ways in which it began, each with its time in seconds.
export type Claims = { sub: string; email?: string; isTest: boolean; amr?: (string | { method: string; timestamp: number })[] };

// The library asks a sign-in service that fails again and again for 30 s. A person sees sooner that it is not answering.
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

const isPassing = ({ name, status }: AuthError) => name === "AuthRetryableFetchError" || name === "AuthUnknownError" || status === 429 || (status ?? 0) >= 500;

// The names that Supabase has for them, and that access.ts knows. The server begins the sessions of test people too.
const methodOf = (method: SignInMethod, isTest: boolean) =>
  method === "code" || (method === "server" && isTest) ? "otp" : method === "server" ? "oauth" : "passkey";

async function claimsFromCognito(jar: CookieJar): Promise<Claims | undefined> {
  const opened = await openedBy(jar).catch((error: unknown) => {
    throw new SessionUnknown(`Checking a session failed: ${error instanceof Error ? error.name : "unknown"}`);
  });
  if (!opened) return undefined;
  const { id, method, at } = opened;
  const { data, error } = await adminClient().from("people").select("email, is_test").eq("user_id", id).maybeSingle<{ email: string; is_test: boolean }>();
  if (error) throw new SessionUnknown(`Loading the person of a session failed: ${error.code ?? error.message}`);
  return data ? { sub: id, email: data.email, isTest: data.is_test, amr: [{ method: methodOf(method, data.is_test), timestamp: at }] } : undefined;
}

// Nothing for what is no session, or one of somebody without a row in people.
async function claimsFrom(jar: CookieJar): Promise<Claims | undefined> {
  if (POOL) return claimsFromCognito(jar);
  const supabase = clientWith(jar);
  // The library returns what the sign-in service says, and throws for cookies that it cannot read.
  const checked = await supabase.auth.getClaims().catch((error: unknown) => {
    console.warn(`The cookies of a session could not be read: ${error instanceof Error ? error.name : "unknown"}`);
    return { data: null, error: null };
  });
  if (checked.error && isPassing(checked.error)) throw new SessionUnknown(`Checking a session failed: ${checked.error.message}`);
  const claims = checked.data?.claims;
  if (!claims) return undefined;
  const { data, error, status } = await supabase.rpc("me", {}, { get: true }).maybeSingle<{ is_test: boolean }>();
  // The database takes the same keys and times, and does not take this session.
  if (status === 401) return undefined;
  if (error) throw new SessionUnknown(`Loading the person of a session failed: ${error.code ?? error.message}`);
  return data ? { ...claims, isTest: data.is_test } : undefined;
}

async function check(session: string, jar: CookieJar) {
  const now = Date.now();
  const claims = await claimsFrom(jar);
  const endsAt = (POOL ? endOf(session) : (openSession(session)?.endsAt ?? 0)) - RENEWED_MS;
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

// Who a session belongs to. Checking its signature and preparing the library for it cost more than everything else that a
// small question does, so a session that was checked is known by its exact cookies for a while. One that is
// renewed on the way is kept in the jar. Throws SessionUnknown when nobody can say.
export async function claimsOf(jar: CookieJar) {
  const session = POOL ? accessIn(jar) : sessionIn(jar.getAll());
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
