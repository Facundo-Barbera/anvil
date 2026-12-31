"use client";

import { useLayoutEffect, useRef, type ComponentProps } from "react";
import { cn } from "./cn";
import { Textarea } from "./field";

type CodeEditorProps = Omit<ComponentProps<"textarea">, "value" | "onScroll" | "ref"> & { value: string };

// A textarea with the numbers of its lines. They are spans, so that it can go inside a label.
export function CodeEditor({ value, className, ...props }: CodeEditorProps) {
  const field = useRef<HTMLTextAreaElement>(null);
  const numbers = useRef<HTMLSpanElement>(null);
  const count = value.split(/\r\n?|\n/).length;
  const follow = () => {
    if (field.current && numbers.current) numbers.current.style.transform = `translateY(-${field.current.scrollTop}px)`;
  };
  // Also after each render, since a shorter value can move the text without a scroll event in time.
  useLayoutEffect(follow);

  return (
    <span className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] rounded-md bg-tint">
      <span
        aria-hidden
        className="relative overflow-hidden text-right text-sm font-normal text-muted-foreground select-none touch:text-heading"
        style={{ width: `calc(${Math.max(2, String(count).length)}ch + 20px)` }}
      >
        {/* Out of the flow, so that only the textarea decides the height. */}
        <span ref={numbers} className="absolute inset-x-0 top-0 block py-2 pr-2 pl-3 whitespace-pre">
          {Array.from({ length: count }, (_, index) => index + 1).join("\n")}
        </span>
      </span>
      <Textarea {...props} ref={field} value={value} wrap="off" onScroll={follow} className={cn("rounded-l-none bg-transparent", className)} />
    </span>
  );
}
