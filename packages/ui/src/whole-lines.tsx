"use client";

import { useEffect, useLayoutEffect, useRef, type ComponentProps, type RefObject } from "react";
import { cn } from "./cn";

// More than this is not a line, so it may be cut.
const TALLEST = 48;

// The lines of text and the icons that a horizontal line at `y` goes through.
function cutAt(node: Node, y: number): DOMRect[] {
  const through = ({ top, bottom }: DOMRect) => top < y && bottom > y;
  return [...node.childNodes].flatMap((child) => {
    if (child instanceof Text) {
      const range = document.createRange();
      range.selectNodeContents(child);
      return [...range.getClientRects()].filter(through);
    }
    if (!(child instanceof Element) || !through(child.getBoundingClientRect())) return [];
    if (child instanceof SVGElement) return [child.getBoundingClientRect()];
    // The background of inline code is a little taller than its text.
    const own = getComputedStyle(child).display === "inline" ? [...child.getClientRects()].filter(through) : [];
    return [...own, ...cutAt(child, y)];
  });
}

// How far from `y` the nearest place is that goes through no line, upwards or downwards.
function gap(content: Node, y: number, way: "up" | "down") {
  let edge = y;
  for (let cut = cutAt(content, edge); cut.length; cut = cutAt(content, edge)) {
    edge = way === "up" ? Math.min(...cut.map(({ top }) => top)) - 1 : Math.max(...cut.map(({ bottom }) => bottom)) + 1;
    if (Math.abs(edge - y) > TALLEST) return 0;
  }
  return Math.abs(edge - y);
}

type WholeLinesProps = ComponentProps<"div"> & {
  ref?: RefObject<HTMLDivElement | null>;
  // The color of what is behind it.
  surface?: string;
};

// Scrolls like any other area, but a line that does not fit whole at the top or the bottom is not shown.
export function WholeLines({ ref, className, surface = "bg-background", onScroll, children, ...rest }: WholeLinesProps) {
  const own = useRef<HTMLDivElement>(null);
  const area = ref ?? own;
  const content = useRef<HTMLDivElement>(null);
  const above = useRef<HTMLDivElement>(null);
  const below = useRef<HTMLDivElement>(null);

  const cover = () => {
    if (!area.current || !content.current || !above.current || !below.current) return;
    const { top, bottom } = area.current.getBoundingClientRect();
    const [first, last] = [gap(content.current, top, "down"), gap(content.current, bottom, "up")];
    // The scrollbar stays in sight.
    const width = `${area.current.clientWidth}px`;
    Object.assign(above.current.style, { height: `${first}px`, width });
    Object.assign(below.current.style, { height: `${last}px`, width });
  };

  useLayoutEffect(cover);

  useEffect(() => {
    const sizes = new ResizeObserver(cover);
    for (const element of [area.current, content.current]) if (element) sizes.observe(element);
    return () => sizes.disconnect();
    // `cover` reads only refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="relative isolate flex min-h-0 flex-1 flex-col outline-offset-[-2px] has-[>:focus-visible]:outline-2 has-[>:focus-visible]:outline-ring">
      <div
        ref={area}
        onScroll={(event) => {
          cover();
          onScroll?.(event);
        }}
        className="relative min-h-0 flex-1 overflow-y-auto outline-none"
        {...rest}
      >
        <div ref={content} className={cn("min-w-0", className)}>
          {children}
        </div>
      </div>
      <div ref={above} aria-hidden className={cn("pointer-events-none absolute top-0 left-0", surface)} />
      <div ref={below} aria-hidden className={cn("pointer-events-none absolute bottom-0 left-0", surface)} />
    </div>
  );
}
