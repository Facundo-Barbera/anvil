"use client";

import { ArrowLeft, ArrowRight, MoveHorizontal } from "lucide-react";
import { useEffect, useRef, useState, type ReactElement, type RefObject } from "react";
import { cn } from "./lib/utils";

const cues = {
  right: { icon: ArrowRight, words: "More to the right" },
  left: { icon: ArrowLeft, words: "More to the left" },
  both: { icon: MoveHorizontal, words: "More on both sides" },
};

// A phone hides its scrollbars, so this line says in words where the box has more.
// It always has its place, so that nothing moves when it shows.
export function ScrollCue({ box, className }: { box: RefObject<HTMLElement | null>; className?: string }) {
  const [more, setMore] = useState<keyof typeof cues>();

  useEffect(() => {
    const element = box.current!;
    const look = () => {
      const { scrollLeft, scrollWidth, clientWidth } = element;
      const [left, right] = [scrollLeft > 1, scrollWidth - clientWidth - scrollLeft > 1];
      setMore(left && right ? "both" : right ? "right" : left ? "left" : undefined);
    };
    const watch = new ResizeObserver(look);
    watch.observe(element);
    watch.observe(element.firstElementChild!);
    element.addEventListener("scroll", look);
    return () => {
      watch.disconnect();
      element.removeEventListener("scroll", look);
    };
  }, [box]);

  const { icon: Icon, words } = cues[more ?? "right"];
  return (
    <p aria-hidden className={cn("flex h-5 items-center gap-1.5 text-xs text-muted-foreground", className, !more && "invisible")}>
      <Icon className="size-3" />
      {words}
    </p>
  );
}

type SideScrollProps = { label?: string; className?: string; cueClassName?: string; children: ReactElement };

// Holds what is wider than the screen. It takes one element, whose size it follows.
export function SideScroll({ label, className, cueClassName, children }: SideScrollProps) {
  const box = useRef<HTMLDivElement>(null);
  return (
    <div className="grid min-w-0 *:min-w-0">
      <div ref={box} role="group" aria-label={label} tabIndex={0} className={cn("overflow-x-auto", className)}>
        {children}
      </div>
      <ScrollCue box={box} className={cueClassName} />
    </div>
  );
}
