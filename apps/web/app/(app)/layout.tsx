import type { ReactNode } from "react";
import { threads } from "@/lib/delegation/sources";
import { requireAccess } from "@/lib/session";
import { Shell } from "./shell";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const { id, email } = await requireAccess("passkey");
  return (
    <Shell email={email} threads={await threads.list(id)}>
      {children}
    </Shell>
  );
}
