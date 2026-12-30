"use client";

import { ToggleGroup as TogglePrimitive } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "./cn";

const item =
  "inline-flex min-h-8 items-center justify-center gap-2 rounded-md border border-input px-3 py-1 text-sm hover:bg-accent disabled:cursor-not-allowed disabled:border-dashed disabled:text-muted-foreground max-md:min-h-11 data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:font-medium data-[state=on]:text-primary-foreground [&_svg]:size-4 [&_svg]:shrink-0";

export function ToggleGroup({ className, ...props }: ComponentProps<typeof TogglePrimitive.Root>) {
  return <TogglePrimitive.Root className={cn("flex flex-wrap gap-1", className)} {...props} />;
}

export function ToggleGroupItem({ className, ...props }: ComponentProps<typeof TogglePrimitive.Item>) {
  return <TogglePrimitive.Item className={cn(item, className)} {...props} />;
}
