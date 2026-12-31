import type { DeliveryRequest, ThreadAccess, ThreadState } from "@/lib/threads/types";

type PlanReference = { version: number; sha256: string };

export type ThreadRepository = {
  threadId: string;
  ownerId: string;
  title: string;
  state: ThreadState;
  stateVersion: number;
  repository: string | null;
  access: ThreadAccess;
  latestPlan: PlanReference | null;
  approvedPlan: PlanReference | null;
  delivery: DeliveryRequest | null;
  deliverToDefault: boolean;
};

export function effectiveAccess(thread: ThreadRepository): ThreadAccess {
  if (!thread.repository) return "none";
  const { approvedPlan, latestPlan } = thread;
  if (thread.access !== "write" || latestPlan === null) return thread.access;

  const approved =
    approvedPlan !== null &&
    approvedPlan.version === latestPlan.version &&
    approvedPlan.sha256 === latestPlan.sha256;
  return approved ? "write" : "read";
}
