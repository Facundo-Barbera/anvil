"use client";

import { Brand } from "@anvil/ui/brand";
import type { ComponentProps } from "react";
import { Failed } from "./failed";

// Loads the page from the start: what is here did not work.
const HomeLink = (props: ComponentProps<"a">) => <a {...props} />;

// For a layout that failed. A page that fails keeps the layout around it, see the error.tsx of each group.
export default function ErrorPage({ retry }: { retry: () => void }) {
  return (
    <main className="mx-auto grid max-w-160 gap-6 px-4 pt-[14dvh]">
      <Brand link={HomeLink} home="/" product="anvil" />
      <Failed retry={retry} />
    </main>
  );
}
