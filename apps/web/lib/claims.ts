import type { JwtPayload, SupabaseClient } from "@supabase/supabase-js";
import { openSession, sessionIn } from "./session-cookie";

// As long as the library keeps the keys that sign sessions, so that a key that is no longer good ends here as soon as there.
const KEPT_MS = 10 * 60_000;
// The library renews a session in its last 90 seconds, and has to be asked then.
const RENEWED_MS = 2 * 60_000;
const MOST = 100;

// A session of somebody in people.
export type Claims = JwtPayload & { isTest: boolean };

const kept = new Map<string, { claims: Claims; until: number }>();

// Nothing for a session of somebody without a row in people.
async function claimsFrom(supabase: SupabaseClient): Promise<Claims | undefined> {
  const claims = (await supabase.auth.getClaims()).data?.claims;
  if (!claims) return undefined;
  const { data, error } = await supabase.rpc("me", {}, { get: true }).maybeSingle<{ is_test: boolean }>();
  if (error) throw new Error(`Loading the person of a session failed: ${error.code}`);
  return data ? { ...claims, isTest: data.is_test } : undefined;
}

// Who a session belongs to. Checking its signature and preparing the library for it cost more than everything else that a
// small question does, so a session that was checked is known by its exact cookies for a while. A new one is checked with the client that
// `connect` makes.
export async function claimsOf(cookies: Parameters<typeof sessionIn>[0], connect: () => SupabaseClient | Promise<SupabaseClient>) {
  const session = sessionIn(cookies);
  if (!session) return undefined;
  const now = Date.now();
  const known = kept.get(session);
  if (known && known.until > now) return known.claims;
  kept.delete(session);
  const claims = await claimsFrom(await connect());
  const until = Math.min(now + KEPT_MS, (openSession(session)?.endsAt ?? 0) - RENEWED_MS);
  if (claims && until > now) {
    if (kept.size >= MOST) kept.clear();
    kept.set(session, { claims, until });
  }
  return claims;
}
