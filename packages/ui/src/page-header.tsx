import type { ReactNode } from "react";

function TitleRow({ title, aside }: { title: string; aside?: ReactNode }) {
  return (
    <div className="flex w-full flex-wrap items-start justify-between gap-x-4 gap-y-2">
      <h1 className="min-w-40 flex-1 basis-0 text-lg text-balance wrap-anywhere">{title}</h1>
      {aside && <div className="ml-auto flex flex-wrap items-center justify-end gap-2">{aside}</div>}
    </div>
  );
}

type PageHeaderProps = { title: string; back?: ReactNode; status?: ReactNode; actions?: ReactNode };

export function PageHeader({ title, back, status, actions }: PageHeaderProps) {
  return (
    <header className="grid justify-items-start gap-2">
      {back}
      <TitleRow title={title} aside={status} />
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  );
}
