"use client";

import { Toggle as TogglePrimitive, ToggleGroup as ToggleGroupPrimitive } from "@ui-sdk/react/toggle";
import type { ComponentProps } from "react";
import { cn } from "@anvil/ui/lib/utils";

export function ToggleGroup<T extends string = string>({ className, ...props }: ComponentProps<typeof ToggleGroupPrimitive<T>>) {
  return <ToggleGroupPrimitive<T> className={cn("flex flex-wrap gap-1", className)} {...props} />;
}

export function ToggleGroupItem({ className, ...props }: ComponentProps<typeof TogglePrimitive>) {
  return (
    <TogglePrimitive
      className={cn(
        "inline-flex min-h-8 items-center justify-center gap-2 rounded-md bg-secondary px-3 py-1 text-sm hover:bg-accent data-disabled:cursor-not-allowed data-disabled:text-muted-foreground data-pressed:bg-primary data-pressed:font-medium data-pressed:text-primary-foreground touch:min-h-11 [&_svg]:size-4 [&_svg]:shrink-0",
        className,
      )}
      {...props}
    />
  );
}
