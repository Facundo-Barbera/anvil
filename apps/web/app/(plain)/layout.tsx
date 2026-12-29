import Link from "next/link";
import type { ReactNode } from "react";

export default function PlainLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <header className="legacy site-header">
        <Link href="/" className="brand" aria-label="BiXKU anvil">
          <span className="logo w-32" />
          <span>anvil</span>
        </Link>
      </header>
      <main className="legacy">{children}</main>
    </>
  );
}
