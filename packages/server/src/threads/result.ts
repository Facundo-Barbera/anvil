import { NOT_ACHIEVED } from "@anvil/protocol";

type Ended = { [NOT_ACHIEVED]?: unknown; delivery?: unknown };

// Why a thread that is done did not do what it was asked. Null when it did, as far as it said.
export function whyNotAchieved({ [NOT_ACHIEVED]: said, delivery }: Ended): string | null {
  if (said) return typeof said === "string" ? said : "The thread did not say why.";
  const { status, message } = (delivery ?? {}) as { status?: string; message?: string };
  return status === "failed" ? (message ?? "Its commits were not delivered.") : null;
}
