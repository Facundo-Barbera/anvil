import type { Claims } from "./claims";

export type Access = "none" | "code" | "passkey";

// Of a passkey, and of a sign-in with GitHub. The database has the same times, in private.signed_in.
const SIGNED_IN_MAX_AGE = 7 * 24 * 60 * 60;
const CODE_MAX_AGE = 15 * 60;
const E2E_MAX_AGE = 24 * 60 * 60;

export function readAccess(claims: Claims | undefined): Access {
  if (!claims) return "none";

  const now = Date.now() / 1000;
  const usedWithin = (method: string, maxAge: number) =>
    (claims.amr ?? []).some(
      (entry) =>
        typeof entry !== "string" &&
        entry.method === method &&
        now - entry.timestamp < maxAge,
    );

  if (claims.isTest) return usedWithin("otp", E2E_MAX_AGE) ? "passkey" : "none";
  if (usedWithin("passkey", SIGNED_IN_MAX_AGE) || usedWithin("oauth", SIGNED_IN_MAX_AGE)) return "passkey";
  if (usedWithin("otp", CODE_MAX_AGE)) return "code";
  return "none";
}
