import type { Claims } from "./claims";

export type Access = "none" | "code" | "passkey";

// Of a passkey, and of a sign-in with GitHub.
const SIGNED_IN_MAX_AGE = 7 * 24 * 60 * 60;
const CODE_MAX_AGE = 15 * 60;
const E2E_MAX_AGE = 24 * 60 * 60;

export function readAccess(claims: Claims | undefined): Access {
  if (!claims) return "none";

  const { method, at, isTest } = claims;
  const isWithin = (age: number) => Date.now() / 1000 - at < age;

  // The server begins the sessions of test people, who have no passkey.
  if (isTest) return method !== "passkey" && isWithin(E2E_MAX_AGE) ? "passkey" : "none";
  if (method === "code") return isWithin(CODE_MAX_AGE) ? "code" : "none";
  return isWithin(SIGNED_IN_MAX_AGE) ? "passkey" : "none";
}
