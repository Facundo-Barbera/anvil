import type { TickJob } from "@/lib/contracts/pr10";
import { connection } from "@/lib/router/server";
import { deliverDue } from "@/lib/webhooks/deliver";

const webhooks: TickJob = {
  name: "webhooks",
  async run() {
    await deliverDue();
  },
};

export function tickJobs(): TickJob[] {
  const connected = connection();
  if (!connected) return [webhooks];
  const { queue, lifecycle, router } = connected;
  const lost: TickJob = { name: "lost", run: () => queue.failLost() };
  return [webhooks, lost, lifecycle.job, router.job];
}
