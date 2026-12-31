import { CircleX } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "./cn";

const control =
  "min-h-8 w-full rounded-md bg-tint px-3 py-1 text-sm font-normal placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:text-muted-foreground touch:min-h-11 touch:text-heading";

type FieldProps = { label: string; note?: string; error?: string; children: ReactNode };

export function Field({ label, note, error, children }: FieldProps) {
  return (
    <label className="grid gap-1.5 text-sm font-medium">
      <span>
        {label}
        {note && <span className="font-normal text-muted-foreground"> ({note})</span>}
      </span>
      {children}
      {error && <FieldError>{error}</FieldError>}
    </label>
  );
}

export function FieldError({ children }: { children: ReactNode }) {
  return (
    <span className="flex items-start gap-1.5 text-sm font-strong wrap-anywhere">
      <CircleX aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0">{children}</span>
    </span>
  );
}

export function Input({ className, ...props }: ComponentProps<"input">) {
  return <input className={cn(control, className)} {...props} />;
}

export function Textarea({ className, ...props }: ComponentProps<"textarea">) {
  return <textarea className={cn(control, "field-sizing-content max-h-64 min-h-16 resize-y px-3 py-2", className)} {...props} />;
}
