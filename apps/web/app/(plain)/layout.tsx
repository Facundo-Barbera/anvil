import Link from "next/link";
import type { ReactNode } from "react";

export default function PlainLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <header className="border-b bg-card px-4 py-2">
        <Link
          href="/"
          aria-label="BiXKU anvil"
          className="inline-flex items-center gap-3 rounded-md p-1 font-medium text-foreground no-underline hover:underline"
        >
          <span className="logo w-30" />
          <span className="border-l border-input pl-3">anvil</span>
        </Link>
      </header>
      <main className="mx-auto grid max-w-md gap-6 px-4 pt-8 pb-16 *:min-w-0">{children}</main>
    </>
  );
}
