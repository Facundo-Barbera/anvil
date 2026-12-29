import type { ReactNode } from "react";

type EmptyStateProps = { title: string; description: ReactNode; children?: ReactNode };

export function EmptyState({ title, description, children }: EmptyStateProps) {
  return (
    <div className="grid justify-items-start gap-3 rounded-lg border border-dashed border-input p-4 md:p-8">
      <h2>{title}</h2>
      <p className="max-w-[60ch]">{description}</p>
      {children && <div className="flex flex-wrap gap-2">{children}</div>}
    </div>
  );
}
