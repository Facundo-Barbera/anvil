import type { ThreadRepository } from "@/lib/contracts/pr11";
import type { ThreadAccess } from "@/lib/threads/types";

export function effectiveAccess(thread: ThreadRepository): ThreadAccess {
  if (!thread.repository) return "none";
  const { approvedPlan, latestPlan } = thread;
  if (thread.access !== "write" || (!thread.askFirst && latestPlan === null)) return thread.access;

  const approved =
    approvedPlan !== null &&
    latestPlan !== null &&
    approvedPlan.version === latestPlan.version &&
    approvedPlan.sha256 === latestPlan.sha256;
  return approved ? "write" : "read";
}
