import type { ReactNode } from "react";
import { threads } from "@/lib/delegation/sources";
import { countWaitingPlans } from "@/lib/plans/threads";
import { requireAccess } from "@/lib/session";
import { Shell } from "./shell";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const { email } = await requireAccess("passkey");
  const [waitingPlans, all] = await Promise.all([countWaitingPlans(), threads.list()]);
  return (
    <Shell email={email} waitingPlans={waitingPlans} threads={all}>
      {children}
    </Shell>
  );
}
