import type { ReactNode } from "react";

export function TitleRow({ as: Heading, title, aside }: { as: "h1" | "h2"; title: string; aside?: ReactNode }) {
  return (
    <div className="flex w-full flex-wrap items-start justify-between gap-x-4 gap-y-2">
      <Heading className="min-w-40 flex-1 basis-0 text-lg text-balance wrap-anywhere">{title}</Heading>
      {aside && <div className="ml-auto flex flex-wrap items-center justify-end gap-2">{aside}</div>}
    </div>
  );
}

type PageHeaderProps = { title: string; back?: ReactNode; status?: ReactNode; actions?: ReactNode };

export function PageHeader({ title, back, status, actions }: PageHeaderProps) {
  return (
    <header className="grid justify-items-start gap-2">
      {back}
      <TitleRow as="h1" title={title} aside={status} />
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  );
}
