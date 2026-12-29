import type { AccessMode, ThreadRepository } from "@/lib/contracts/pr11";

export function effectiveAccess(thread: ThreadRepository): AccessMode {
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
