import "server-only";
import { call } from "@anvil/server/database/client";

// Also false for an address that nobody has here.
export const claimAttempt = (kind: "send" | "verify", email: string) =>
  call<boolean>("claim_sign_in_attempt", { attempt_kind: kind, p_email: email }, "Checking the limit of attempts");
