import type { ReactNode } from "react";

type Props = {
  label: string;
  need?: "required" | "optional";
  hint?: string;
  children: ReactNode;
};

export function Field({ label, need, hint, children }: Props) {
  return (
    <label>
      <span>
        {label}
        {need && <span className="field-note"> ({need})</span>}
      </span>
      {children}
      {hint && <span className="field-note">{hint}</span>}
    </label>
  );
}
