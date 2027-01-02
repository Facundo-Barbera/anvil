"use client";

import * as DialogPrimitive from "@ui-sdk/react/dialog";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn, pageBody } from "@anvil/ui/lib/utils";

export const Dialog = DialogPrimitive.Dialog;
export const DialogTrigger = DialogPrimitive.DialogTrigger;
export const DialogClose = DialogPrimitive.DialogClose;

const contentVariants = cva("fixed m-0 h-auto w-auto max-w-none text-popover-foreground outline-none", {
  variants: {
    placement: {
      // A phone has it at the bottom, near the finger.
      center:
        "inset-x-0 top-auto bottom-0 grid max-h-[90dvh] gap-4 overflow-y-auto rounded-t-lg bg-popover p-6 pb-[max(--spacing(6),env(safe-area-inset-bottom))] shadow-floating backdrop:bg-background/60 *:min-w-0 phone:pr-[max(--spacing(6),env(safe-area-inset-right))] phone:pl-[max(--spacing(6),env(safe-area-inset-left))] desk:inset-x-auto desk:top-1/2 desk:bottom-auto desk:left-1/2 desk:w-120 desk:-translate-1/2 desk:rounded-lg",
      top: "inset-x-auto top-[12dvh] bottom-auto left-1/2 flex max-h-[min(32rem,76dvh)] w-160 max-w-[calc(100vw-1rem)] -translate-x-1/2 flex-col overflow-hidden rounded-lg bg-popover shadow-floating backdrop:bg-background/60 phone:top-[max(--spacing(2),env(safe-area-inset-top))]",
      side: "inset-y-0 right-auto left-0 flex h-dvh max-h-none w-[calc(--spacing(80)+env(safe-area-inset-left))] max-w-[90vw] flex-col gap-2 bg-sidebar pt-[max(--spacing(1),env(safe-area-inset-top))] pr-2 pb-[max(--spacing(2),env(safe-area-inset-bottom))] pl-[max(--spacing(2),env(safe-area-inset-left))] shadow-floating backdrop:bg-background/90",
      screen: "inset-0 h-dvh max-h-none w-full bg-background",
    },
  },
  defaultVariants: { placement: "center" },
});

export function DialogContent({ className, placement, ...props }: ComponentProps<typeof DialogPrimitive.DialogContent> & VariantProps<typeof contentVariants>) {
  return <DialogPrimitive.DialogContent container={pageBody()} className={cn(contentVariants({ placement }), className)} {...props} />;
}

export function DialogTitle({ className, ...props }: ComponentProps<typeof DialogPrimitive.DialogTitle>) {
  return <DialogPrimitive.DialogTitle className={cn("text-lg", className)} {...props} />;
}

export function DialogDescription({ className, ...props }: ComponentProps<typeof DialogPrimitive.DialogDescription>) {
  return <DialogPrimitive.DialogDescription className={cn("text-prose text-muted-foreground", className)} {...props} />;
}
