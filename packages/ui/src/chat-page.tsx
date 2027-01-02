"use client";

import { PanelRight, X } from "lucide-react";
import type { ReactNode } from "react";
import { MenuButton } from "./app-shell";
import { Button } from "./components/ui/button";
import { cn } from "./lib/utils";

type ChatPageProps = {
  title: string;
  about: ReactNode;
  actions?: ReactNode;
  details?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
};

// The details take their own space: beside the conversation, or above it where there is no room for both. On a phone
// there is room for one of the two, and the conversation keeps its place until the details close. Beside a keyboard the
// buttons go to the side, where the width is, and the title keeps one low line.
export function ChatPage({ title, about, actions, details, open = false, onOpenChange, children }: ChatPageProps) {
  const shown = open && details !== undefined;
  return (
    <div
      data-fill
      className={cn(
        "relative grid h-full min-h-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] short:grid-cols-[--spacing(11)_minmax(0,1fr)]",
        shown && "desk:max-lg:grid-rows-[auto_fit-content(45%)_minmax(0,1fr)] desk:lg:grid-cols-[minmax(0,1fr)_20rem]",
      )}
    >
      <header className="flex min-h-14 items-center gap-3 border-b px-4 py-2 lg:col-span-full phone:min-h-12 phone:gap-1 phone:px-1 phone:pt-[env(safe-area-inset-top)] phone:pb-0 short:contents short:[&>button]:col-start-1 short:[&>button]:row-span-2 short:[&>button]:row-start-1 short:[&>button]:self-start">
        <MenuButton />
        <div className="min-w-0 flex-1 short:col-start-2 short:row-start-1 short:flex short:items-center short:gap-3 short:border-b short:px-3 short:pt-1">
          <h1 className="line-clamp-2 text-title phone:line-clamp-1 phone:text-base short:text-sm short:min-w-0 short:flex-1" title={title}>
            {title}
          </h1>
          <div className="flex min-w-0 items-center gap-3 text-sm whitespace-nowrap text-muted-foreground phone:text-xs short:max-w-1/2 short:shrink-0">{about}</div>
        </div>
        <div className="flex items-center gap-1 phone:gap-0 short:col-start-1 short:row-span-2 short:row-start-1 short:mt-11 short:flex-col short:self-start">
          {actions}
          {onOpenChange && (
            <Button variant="ghost" aria-expanded={shown} aria-label="Details" onClick={() => onOpenChange(!open)} className="touch:min-w-11">
              <PanelRight aria-hidden className={cn(shown && "phone:hidden")} />
              {shown && <X aria-hidden className="desk:hidden" />}
              <span className="phone:hidden">Details</span>
            </Button>
          )}
        </div>
      </header>
      {shown && (
        <aside
          aria-label="Details"
          className="grid min-h-0 content-start gap-6 overflow-y-auto p-4 text-sm *:min-w-0 desk:max-lg:border-b desk:lg:order-last desk:lg:border-l phone:z-10 phone:col-start-1 phone:row-start-2 short:col-start-2 phone:pb-[calc(--spacing(4)+var(--safe-bottom))]"
        >
          <p className="text-heading font-strong wrap-anywhere desk:hidden">{title}</p>
          {details}
        </aside>
      )}
      <div className={cn("flex min-h-0 flex-col phone:col-start-1 phone:row-start-2 short:col-start-2", shown && "phone:invisible")}>{children}</div>
    </div>
  );
}

// Where the composer sits, below the conversation.
export function ChatFoot({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto grid w-full max-w-184 gap-2 px-4 pb-[max(--spacing(4),var(--safe-bottom))] *:min-w-0 phone:px-2 phone:pb-[max(--spacing(2),var(--safe-bottom))] short:px-1 short:pb-1">
      {children}
    </div>
  );
}
