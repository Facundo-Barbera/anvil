import type { ReactNode } from "react";

export function Section({ id, title, children }: { id?: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="grid scroll-mt-4 gap-3 *:min-w-0">
      <h2>{title}</h2>
      {children}
    </section>
  );
}
