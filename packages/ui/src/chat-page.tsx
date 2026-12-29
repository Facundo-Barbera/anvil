import type { ReactNode } from "react";
import { Disclosure } from "./disclosure";

type ChatPageProps = { title: string; back: ReactNode; actions: ReactNode; details: ReactNode; children: ReactNode };

export function ChatPage({ title, back, actions, details, children }: ChatPageProps) {
  return (
    <div
      data-fill
      className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_auto_minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_20rem] lg:grid-rows-[auto_minmax(0,1fr)]"
    >
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2 lg:col-span-2">
        {back}
        <h1 className="min-w-40 flex-1 truncate" title={title}>
          {title}
        </h1>
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      </header>
      <div className="relative max-h-[50dvh] overflow-y-auto border-b p-2 lg:hidden">
        <Disclosure title="Details">{details}</Disclosure>
      </div>
      <div className="flex min-h-0 flex-col">{children}</div>
      <aside aria-label="Details" className="relative grid min-h-0 content-start gap-4 overflow-y-auto border-l p-4 *:min-w-0 max-lg:hidden">
        {details}
      </aside>
    </div>
  );
}
