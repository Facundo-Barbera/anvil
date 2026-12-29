import type { ReactNode } from "react";
import { requireAccess } from "@/lib/session";
import { Shell } from "./shell";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const { email } = await requireAccess("passkey");
  return <Shell email={email}>{children}</Shell>;
}
