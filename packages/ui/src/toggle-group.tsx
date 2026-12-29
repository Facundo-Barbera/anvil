"use client";

import { ToggleGroup as TogglePrimitive } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "./cn";
import { segmentItem, segmentList } from "./segment";

export function ToggleGroup({ className, ...props }: ComponentProps<typeof TogglePrimitive.Root>) {
  return <TogglePrimitive.Root className={cn(segmentList, className)} {...props} />;
}

export function ToggleGroupItem({ className, ...props }: ComponentProps<typeof TogglePrimitive.Item>) {
  return <TogglePrimitive.Item className={cn(segmentItem, className)} {...props} />;
}
