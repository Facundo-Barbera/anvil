"use client";

import { Check, Minus } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "./cn";

// The text beside it says the state, such as "Write: On", and pressing it changes that.
type SwitchProps = { checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean; children: ReactNode };

export function Switch({ checked, onChange, disabled, children }: SwitchProps) {
  const Mark = checked ? Check : Minus;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      disabled={disabled}
      className="group inline-flex min-h-8 max-w-full items-center gap-2 rounded-md py-1 text-left text-sm font-medium disabled:cursor-not-allowed disabled:text-muted-foreground touch:min-h-11"
    >
      <span
        className={cn(
          "flex h-5 w-9 shrink-0 items-center rounded-md p-0.5 ring-1 ring-inset",
          checked ? "bg-primary ring-primary" : "bg-background ring-muted-foreground group-hover:bg-tint-strong",
        )}
      >
        <span
          className={cn(
            "grid size-4 place-items-center rounded-md motion-safe:transition-transform",
            checked ? "translate-x-4 bg-primary-foreground text-primary" : "bg-muted-foreground text-background",
          )}
        >
          <Mark aria-hidden className="size-3" />
        </span>
      </span>
      <span className="min-w-0">{children}</span>
    </button>
  );
}
