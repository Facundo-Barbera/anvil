import type { ReactNode } from "react";
import { Disclosure } from "./disclosure";

type ChatPageProps = { title: string; about: string; actions: ReactNode; details: ReactNode; children: ReactNode };

export function ChatPage({ title, about, actions, details, children }: ChatPageProps) {
  return (
    <div
      data-fill
      className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_auto_minmax(0,1fr)] xl:grid-cols-[minmax(0,1fr)_20rem] xl:grid-rows-[auto_minmax(0,1fr)]"
    >
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2 xl:col-span-2">
        <div className="min-w-60 flex-1">
          <h1 className="truncate" title={title}>
            {title}
          </h1>
          <p className="truncate text-sm text-muted-foreground">{about}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      </header>
      <div className="relative max-h-[50dvh] overflow-y-auto border-b p-2 xl:hidden">
        <Disclosure title="Details">{details}</Disclosure>
      </div>
      <div className="flex min-h-0 flex-col">{children}</div>
      <aside aria-label="Details" className="relative grid min-h-0 content-start gap-4 overflow-y-auto border-l p-4 *:min-w-0 max-xl:hidden">
        {details}
      </aside>
    </div>
  );
}
