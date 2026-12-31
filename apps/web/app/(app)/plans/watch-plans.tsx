"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { useThreads } from "../thread-store";

// The server draws the plans. The list of threads hears of every change without asking the website, so the page is drawn
// again only when a plan it shows is another one, was decided, or waits for a decision.
export function WatchPlans({ thread }: { thread?: string }) {
  const router = useRouter();
  const { threads } = useThreads();
  const plans = threads
    .filter(({ id, latestPlan }) => (thread ? id === thread : latestPlan !== null))
    .map(({ id, latestPlan, planApproved, waitingFor }) => `${id} ${latestPlan} ${planApproved} ${waitingFor}`)
    .sort()
    .join();
  const drawn = useRef(plans);
  useEffect(() => {
    if (drawn.current === plans) return;
    drawn.current = plans;
    router.refresh();
  }, [plans, router]);
  return null;
}
