import type { ReactNode } from "react";

// The whole screen, without the sidebar and the margins of anvil: each proposal draws its own.
export default function MockupsLayout({ children }: { children: ReactNode }) {
  return <main className="fixed inset-0 flex h-dvh flex-col overflow-clip pb-[env(safe-area-inset-bottom)]">{children}</main>;
}
