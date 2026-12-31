"use client";

import { useLayoutEffect, useRef, type ComponentProps } from "react";
import { cn } from "./cn";
import { Textarea } from "./field";

type CodeEditorProps = Omit<ComponentProps<"textarea">, "value" | "onScroll" | "ref"> & { value: string };

// A textarea with the numbers of its lines, which never wrap, so that each number stays beside its own.
export function CodeEditor({ value, className, ...props }: CodeEditorProps) {
  const area = useRef<HTMLTextAreaElement>(null);
  const numbers = useRef<HTMLSpanElement>(null);
  // A break at the end counts, as the caret can go to the empty line after it.
  const count = value.split(/\r\n?|\n/).length;
  const digits = Math.max(2, String(count).length);
  const follow = () => {
    numbers.current!.style.transform = `translateY(${-area.current!.scrollTop}px)`;
  };
  // Also after each render, as a new value can move the text without a scroll event in time.
  useLayoutEffect(follow);

  return (
    <span className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] rounded-md bg-tint">
      {/* Only the textarea says how high the row is, so the numbers are taken out of the flow. */}
      <span aria-hidden className="relative overflow-hidden text-right text-sm font-normal text-muted-foreground select-none touch:text-heading" style={{ width: `calc(${digits}ch + 20px)` }}>
        <span ref={numbers} className="absolute inset-x-0 top-0 block py-2 pr-2 pl-3 whitespace-pre">
          {Array.from({ length: count }, (_, index) => index + 1).join("\n")}
        </span>
      </span>
      <Textarea {...props} ref={area} value={value} wrap="off" onScroll={follow} className={cn("rounded-l-none bg-transparent", className)} />
    </span>
  );
}
