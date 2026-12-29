import type { ThreadRepository } from "@/lib/contracts/pr11";
import type { ThreadAccess } from "@/lib/threads/types";

export function effectiveAccess(thread: ThreadRepository): ThreadAccess {
  if (!thread.repository) return "none";
  if (thread.access !== "write" || !thread.askFirst) return thread.access;

  const { approvedPlan, latestPlan } = thread;
  const approved =
    approvedPlan !== null &&
    latestPlan !== null &&
    approvedPlan.version === latestPlan.version &&
    approvedPlan.sha256 === latestPlan.sha256;
  return approved ? "write" : "read";
}
