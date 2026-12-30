"use client";

import { PanelRight } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import { WholeLines } from "./whole-lines";

type ChatPageProps = {
  title: string;
  about: ReactNode;
  actions?: ReactNode;
  details?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
};

// The details take their own space: beside the conversation, or above it where there is no room for both.
export function ChatPage({ title, about, actions, details, open = false, onOpenChange, children }: ChatPageProps) {
  const shown = open && details !== undefined;
  return (
    <div
      data-fill
      className={cn(
        "grid h-full min-h-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)]",
        shown && "max-lg:grid-rows-[auto_fit-content(45%)_minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_20rem]",
      )}
    >
      <header className="flex min-h-14 items-center gap-3 border-b px-4 py-2 lg:col-span-full">
        <div className="min-w-0 flex-1">
          <h1 className="line-clamp-2 text-title" title={title}>
            {title}
          </h1>
          <div className="flex min-w-0 items-center gap-3 text-sm whitespace-nowrap text-muted-foreground">{about}</div>
        </div>
        <div className="flex items-center gap-1">
          {actions}
          {onOpenChange && (
            <Button variant="ghost" aria-expanded={shown} aria-label="Details" onClick={() => onOpenChange(!open)} className="max-md:min-w-11">
              <PanelRight aria-hidden />
              <span className="max-md:hidden">Details</span>
            </Button>
          )}
        </div>
      </header>
      {shown && (
        <aside aria-label="Details" className="flex min-h-0 flex-col text-sm max-lg:border-b lg:order-last lg:border-l">
          <WholeLines className="grid content-start gap-6 p-4 *:min-w-0">{details}</WholeLines>
        </aside>
      )}
      <div className="flex min-h-0 flex-col">{children}</div>
    </div>
  );
}
