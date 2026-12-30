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
    "inset-x-0 bottom-0 grid max-h-[90dvh] gap-4 overflow-y-auto rounded-t-lg p-6 pb-[max(--spacing(6),env(safe-area-inset-bottom))] *:min-w-0 md:inset-x-auto md:top-1/2 md:bottom-auto md:left-1/2 md:w-120 md:-translate-1/2 md:rounded-lg",
  side: "inset-y-0 left-0 flex w-80 max-w-[90vw] flex-col gap-3 p-2 pb-[max(--spacing(3),env(safe-area-inset-bottom))]",
};

export function DialogContent({ title, description, side, children, ...props }: DialogContentProps) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-background/60" />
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
