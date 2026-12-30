"use client";

import { Dialog as DialogPrimitive } from "radix-ui";
import type { ComponentProps, ReactNode } from "react";

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

type DialogContentProps = Omit<ComponentProps<typeof DialogPrimitive.Content>, "title" | "className"> & {
  title: ReactNode;
  description?: ReactNode;
  side?: boolean;
};

const places = {
  middle:
    "inset-x-0 bottom-0 grid max-h-[90dvh] gap-4 overflow-y-auto rounded-t-lg p-6 pb-[max(--spacing(6),env(safe-area-inset-bottom))] phone:pr-[max(--spacing(6),env(safe-area-inset-right))] phone:pl-[max(--spacing(6),env(safe-area-inset-left))] *:min-w-0 desk:inset-x-auto desk:top-1/2 desk:bottom-auto desk:left-1/2 desk:w-120 desk:-translate-1/2 desk:rounded-lg",
  side: "outline-none inset-y-0 left-0 flex w-[calc(--spacing(80)+env(safe-area-inset-left))] max-w-[90vw] flex-col gap-2 pt-[max(--spacing(1),env(safe-area-inset-top))] pr-2 pb-[max(--spacing(2),env(safe-area-inset-bottom))] pl-[max(--spacing(2),env(safe-area-inset-left))]",
};

export function DialogContent({ title, description, side, children, ...props }: DialogContentProps) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className={`fixed inset-0 z-40 ${side ? "bg-background/90" : "bg-background/60"}`} />
      <DialogPrimitive.Content
        {...(description ? {} : { "aria-describedby": undefined })}
        className={`fixed z-50 shadow-floating text-card-foreground ${side ? "bg-sidebar" : "bg-card"} ${places[side ? "side" : "middle"]}`}
        {...props}
      >
        <DialogPrimitive.Title className={side ? "sr-only" : "text-lg"}>{title}</DialogPrimitive.Title>
        {description && <DialogPrimitive.Description className="text-prose text-muted-foreground">{description}</DialogPrimitive.Description>}
        {children}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}
