import type { ReactNode } from "react";
import { countWaitingPlans } from "@/lib/plans/threads";
import { requireAccess } from "@/lib/session";
import { Shell } from "./shell";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const { email } = await requireAccess("passkey");
  const waitingPlans = await countWaitingPlans();
  return (
    <Shell email={email} waitingPlans={waitingPlans}>
      {children}
    </Shell>
  );
}
