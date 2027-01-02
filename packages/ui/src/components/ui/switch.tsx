"use client";

import { Switch as SwitchPrimitive, SwitchThumb } from "@ui-sdk/react/switch";
import { Check, Minus } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "@anvil/ui/lib/utils";

// The thumb has a mark in it, so that its state does not depend on its color.
export function Switch({ className, ...props }: ComponentProps<typeof SwitchPrimitive>) {
  return (
    <SwitchPrimitive
      className={cn(
        "flex h-5 w-9 shrink-0 items-center rounded-md p-0.5 ring-1 ring-inset disabled:cursor-not-allowed disabled:opacity-50 data-checked:bg-primary data-checked:ring-primary data-unchecked:bg-background data-unchecked:ring-muted-foreground data-unchecked:hover:not-disabled:bg-accent",
        className,
      )}
      {...props}
    >
      <SwitchThumb className="group/thumb grid size-4 place-items-center rounded-md data-checked:translate-x-4 data-checked:bg-primary-foreground data-checked:text-primary data-unchecked:bg-muted-foreground data-unchecked:text-background motion-safe:transition-transform">
        <Check aria-hidden className="size-3 group-data-unchecked/thumb:hidden" />
        <Minus aria-hidden className="size-3 group-data-checked/thumb:hidden" />
      </SwitchThumb>
    </SwitchPrimitive>
  );
}
