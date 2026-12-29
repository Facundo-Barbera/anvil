import type { JwtPayload } from "@supabase/supabase-js";

export type Access = "none" | "code" | "passkey";

const PASSKEY_MAX_AGE = 7 * 24 * 60 * 60;
const CODE_MAX_AGE = 15 * 60;

export function ownerEmail() {
  return process.env.ANVIL_OWNER_EMAIL?.trim().toLowerCase() || null;
}

export function readAccess(claims: JwtPayload | undefined): Access {
  const owner = ownerEmail();
  if (!owner || claims?.email?.toLowerCase() !== owner) return "none";

  const now = Date.now() / 1000;
  const usedWithin = (method: string, maxAge: number) =>
    (claims.amr ?? []).some(
      (entry) =>
        typeof entry !== "string" &&
        entry.method === method &&
        now - entry.timestamp < maxAge,
    );

  if (usedWithin("passkey", PASSKEY_MAX_AGE)) return "passkey";
  if (usedWithin("otp", CODE_MAX_AGE)) return "code";
  return "none";
}
