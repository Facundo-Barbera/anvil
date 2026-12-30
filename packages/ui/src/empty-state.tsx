import type { ReactNode } from "react";

type EmptyStateProps = { title: string; description: ReactNode; children?: ReactNode };

export function EmptyState({ title, description, children }: EmptyStateProps) {
  return (
    <div className="grid justify-items-start gap-2 py-4">
      <h2>{title}</h2>
      <p className="max-w-[60ch] text-prose text-muted-foreground">{description}</p>
      {children && <div className="flex flex-wrap gap-2 pt-2">{children}</div>}
    </div>
  );
}
