import type { ReactNode } from "react";

type PageHeaderProps = { title: ReactNode; back?: ReactNode; status?: ReactNode; actions?: ReactNode };

export function PageHeader({ title, back, status, actions }: PageHeaderProps) {
  return (
    <header className="grid justify-items-start gap-3">
      {back}
      <div className="flex w-full flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <h1 className="min-w-40 flex-1 basis-0 text-lg phone:basis-full text-balance wrap-anywhere">{title}</h1>
        {status && <div className="ml-auto flex flex-wrap items-center justify-end gap-2 phone:ml-0">{status}</div>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  );
}
