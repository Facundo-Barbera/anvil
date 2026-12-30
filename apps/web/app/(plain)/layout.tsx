import { Brand } from "@anvil/ui/app-shell";
import Link from "next/link";
import type { ReactNode } from "react";

export default function PlainLayout({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto grid max-w-md gap-6 px-4 pt-[14dvh] pb-16 *:min-w-0">
      <Brand link={Link} home="/" product="anvil" />
      {children}
    </main>
  );
}
