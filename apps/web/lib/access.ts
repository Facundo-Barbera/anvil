import type { JwtPayload } from "@supabase/supabase-js";

export type Access = "none" | "code" | "passkey";

const PASSKEY_MAX_AGE = 7 * 24 * 60 * 60;
const CODE_MAX_AGE = 15 * 60;
const E2E_MAX_AGE = 24 * 60 * 60;

// The user of the bots that test anvil. The migration e2e_user names the same two.
export const e2e = { email: "e2e@anvil.bixku.dev", repository: "Facundo-Barbera/anvil" };

export function ownerEmail() {
  return process.env.ANVIL_OWNER_EMAIL?.trim().toLowerCase() || null;
}

export function readAccess(claims: JwtPayload | undefined): Access {
  const email = claims?.email?.toLowerCase();
  // Who signed in with GitHub has their number there, and only the server can write it.
  const isPerson = Number.isSafeInteger(claims?.app_metadata?.github_id);
  if (!email || (!isPerson && email !== ownerEmail() && email !== e2e.email)) return "none";

  const now = Date.now() / 1000;
  const usedWithin = (method: string, maxAge: number) =>
    (claims?.amr ?? []).some(
      (entry) =>
        typeof entry !== "string" &&
        entry.method === method &&
        now - entry.timestamp < maxAge,
    );

  if (email === e2e.email) return usedWithin("otp", E2E_MAX_AGE) ? "passkey" : "none";
  if (usedWithin("passkey", PASSKEY_MAX_AGE)) return "passkey";
  if (usedWithin("otp", CODE_MAX_AGE)) return "code";
  return "none";
}
