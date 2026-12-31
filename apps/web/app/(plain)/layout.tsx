import { Brand } from "@anvil/ui/brand";
import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

// Home leads whoever is not signed in back here, so it is not worth fetching ahead.
const HomeLink = (props: ComponentProps<typeof Link>) => <Link {...props} prefetch={false} />;

export default function PlainLayout({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto grid max-w-md gap-6 px-4 pt-[14dvh] pb-16 *:min-w-0">
      <Brand link={HomeLink} home="/" product="anvil" />
      {children}
    </main>
  );
}
