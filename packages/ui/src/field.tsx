import type { ComponentProps, ReactNode } from "react";
import { cn } from "./cn";

const control =
  "min-h-8 w-full rounded-md bg-tint px-3 py-1 text-sm font-normal placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:text-muted-foreground max-md:min-h-11 max-md:text-heading";

export function Field({ label, note, children }: { label: string; note?: string; children: ReactNode }) {
  return (
    <label className="grid gap-1.5 text-sm font-medium">
      <span>
        {label}
        {note && <span className="font-normal text-muted-foreground"> ({note})</span>}
      </span>
      {children}
    </label>
  );
}

export function Input({ className, ...props }: ComponentProps<"input">) {
  return <input className={cn(control, className)} {...props} />;
}

export function Textarea({ className, ...props }: ComponentProps<"textarea">) {
  return <textarea className={cn(control, "field-sizing-content max-h-64 min-h-16 resize-y px-3 py-2", className)} {...props} />;
}
