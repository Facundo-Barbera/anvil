import type { Claims } from "./claims";

export type Access = "none" | "code" | "passkey";

// Of a passkey, and of a sign-in with GitHub. The database has the same times, in private.signed_in.
const SIGNED_IN_MAX_AGE = 7 * 24 * 60 * 60;
const CODE_MAX_AGE = 15 * 60;
const E2E_MAX_AGE = 24 * 60 * 60;

// The two people of the checks of anvil, and the only repository they may use. The migration test_people makes them.
export const e2e = { emails: ["e2e@anvil.bixku.dev", "e2e-2@anvil.bixku.dev"], repository: "Facundo-Barbera/anvil" };

// The variable with which a job that declares a session signs in as them, see docs/e2e.md.
export const TEST_SESSION = "ANVIL_TEST_SESSION";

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
