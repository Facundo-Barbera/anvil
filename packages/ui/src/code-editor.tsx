"use client";

import { useLayoutEffect, useRef, type ComponentProps } from "react";
import { Textarea } from "./components/ui/textarea";
import { cn } from "./lib/utils";

type CodeEditorProps = Omit<ComponentProps<typeof Textarea>, "value" | "onScroll" | "ref"> & { value: string };

// A field for code, with the number of each line beside it. Its lines do not wrap, so that each has one number
// and a wide one scrolls inside and not the page.
export function CodeEditor({ value, className, ...props }: CodeEditorProps) {
  const field = useRef<HTMLTextAreaElement>(null);
  const numbers = useRef<HTMLSpanElement>(null);
  const follow = () => {
    if (field.current && numbers.current) numbers.current.style.transform = `translateY(${-field.current.scrollTop}px)`;
  };
  // After each render too, since a new value can move the text without a scroll event.
  useLayoutEffect(follow);
  // A line break at the end gives one more line, because the caret can go there.
  const count = value.split(/\r\n?|\n/).length;
  const digits = Math.max(2, String(count).length);

  return (
    <span className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] rounded-md bg-muted">
      {/* The numbers are out of the flow, so that only the field says how high the two are. */}
      <span
        aria-hidden
        className="relative overflow-hidden text-right text-sm font-normal text-muted-foreground select-none touch:text-heading"
        style={{ width: `calc(${digits}ch + 20px)` }}
      >
        <span ref={numbers} className="absolute inset-x-0 top-0 block py-2 pr-2 pl-3 whitespace-pre">
          {Array.from({ length: count }, (_, index) => index + 1).join("\n")}
        </span>
      </span>
      <Textarea {...props} ref={field} wrap="off" value={value} onScroll={follow} className={cn("rounded-l-none bg-transparent", className)} />
    </span>
  );
}
