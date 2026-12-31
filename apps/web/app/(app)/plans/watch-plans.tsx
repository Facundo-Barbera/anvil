"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { useRuns } from "../run-store";
import { useThreads } from "../thread-store";

// The server draws the plans. The list of threads hears of every change without asking the website, so the page is drawn
// again only when a plan is another one, was decided, or its thread or a flow got to another state. The page of one plan
// shows its work too, so it follows every step of the thread.
export function WatchPlans({ thread }: { thread?: string }) {
  const router = useRouter();
  const { threads } = useThreads();
  const { runs } = useRuns();
  const plans = threads
    .filter(({ id, latestPlan }) => (thread ? id === thread : latestPlan !== null))
    .map(({ id, version, state, latestPlan, planApproved, waitingFor }) => `${id} ${thread ? version : state} ${latestPlan} ${planApproved} ${waitingFor}`)
    .sort()
    .join();
  // The page of one plan draws its runs from the store by itself.
  const flows = thread || !runs ? null : runs.map(({ id, state }) => `${id} ${state}`).sort().join();
  const drawn = useRef({ plans, flows });
  useEffect(() => {
    const before = drawn.current;
    drawn.current = { plans, flows: flows ?? before.flows };
    // The runs that come after the page say nothing new by being there.
    if (before.plans !== plans || (before.flows !== null && flows !== null && before.flows !== flows)) router.refresh();
  }, [plans, flows, router]);
  return null;
}
