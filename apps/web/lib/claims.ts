import type { JwtPayload } from "@supabase/supabase-js";
import { openSession, sessionIn } from "./session-cookie";

// As long as the library keeps the keys that sign sessions, so that a key that is no longer good ends here as soon as there.
const KEPT_MS = 10 * 60_000;
// The library renews a session in its last 90 seconds, and has to be asked then.
const RENEWED_MS = 2 * 60_000;
const MOST = 100;

const kept = new Map<string, { claims: JwtPayload; until: number }>();

// Who a session belongs to. Checking its signature and preparing the library for it cost more than everything else that a
// small question does, so a session that was checked is known by its exact cookies for a while. `ask` checks a new one.
export async function claimsOf(cookies: Parameters<typeof sessionIn>[0], ask: () => Promise<JwtPayload | undefined>) {
  const session = sessionIn(cookies);
  if (!session) return undefined;
  const now = Date.now();
  const known = kept.get(session);
  if (known && known.until > now) return known.claims;
  kept.delete(session);
  const claims = await ask();
  const until = Math.min(now + KEPT_MS, (openSession(session)?.endsAt ?? 0) - RENEWED_MS);
  if (claims && until > now) {
    if (kept.size >= MOST) kept.clear();
    kept.set(session, { claims, until });
  }
  return claims;
}
