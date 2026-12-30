"use client";

import { ScrollCue } from "@anvil/ui/side-scroll";
import { useRef } from "react";

// The plan library writes the diagram, its claim and its text. The cue goes right below the diagram, which is the part that scrolls.
export function Figure({ html }: { html: string }) {
  const diagram = useRef<HTMLElement>(null);
  return (
    <div className="grid touch:[&_summary]:min-h-11 touch:[&_summary]:content-center [&_:is(figcaption,details)]:order-2 [&_.scroll]:min-w-0">
      <div
        ref={(written) => {
          diagram.current = written?.querySelector<HTMLElement>(".scroll") ?? null;
        }}
        className="contents [&_figure]:contents [&>div]:contents"
        dangerouslySetInnerHTML={{ __html: html }}
      />
      <ScrollCue box={diagram} className="order-1" />
    </div>
  );
}
