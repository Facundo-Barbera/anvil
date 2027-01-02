import { CircleX } from "lucide-react";
import type { ReactNode } from "react";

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
