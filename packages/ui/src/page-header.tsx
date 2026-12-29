import type { ReactNode } from "react";

type PageHeaderProps = { title: string; back?: ReactNode; status?: ReactNode; actions?: ReactNode };

export function PageHeader({ title, back, status, actions }: PageHeaderProps) {
  return (
    <header className="grid justify-items-start gap-2">
      {back}
      <div className="flex w-full flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h1 className="min-w-0 text-lg wrap-anywhere">{title}</h1>
        {status}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  );
}
