import type { JwtPayload } from "@supabase/supabase-js";

type Cookie = { name: string; value: string };

const SESSION = /^sb-.+-auth-token(\.\d+)?$/;
const ENCODED = "base64-";
// As long as the library keeps the keys that sign sessions, so that a key that is no longer good ends here as soon as there.
const KEPT_MS = 10 * 60_000;
// The library renews a session in its last 90 seconds, and has to be asked then.
const RENEWED_MS = 2 * 60_000;
const MOST = 100;

const kept = new Map<string, { claims: JwtPayload; until: number }>();

function endOf(session: string) {
  try {
    const text = session.startsWith(ENCODED) ? Buffer.from(session.slice(ENCODED.length), "base64url").toString() : session;
    return Number((JSON.parse(text) as { expires_at: number }).expires_at) * 1000 || 0;
  } catch {
    return 0;
  }
}

// Who a session belongs to. Checking its signature and preparing the library for it cost more than everything else that a
// small question does, so a session that was checked is known by its exact cookies for a while. `ask` checks a new one.
export async function claimsOf(cookies: Cookie[], ask: () => Promise<JwtPayload | undefined>) {
  const session = cookies
    .filter(({ name }) => SESSION.test(name))
    .sort((one, other) => one.name.localeCompare(other.name, "en", { numeric: true }))
    .map(({ value }) => value)
    .join("");
  if (!session) return undefined;
  const now = Date.now();
  const known = kept.get(session);
  if (known && known.until > now) return known.claims;
  kept.delete(session);
  const claims = await ask();
  const until = Math.min(now + KEPT_MS, endOf(session) - RENEWED_MS);
  if (claims && until > now) {
    if (kept.size >= MOST) kept.clear();
    kept.set(session, { claims, until });
  }
  return claims;
}
