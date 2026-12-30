import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

type DisclosureProps = { title: string; badge?: ReactNode; defaultOpen?: boolean; children: ReactNode };

export function Disclosure({ title, badge, defaultOpen, children }: DisclosureProps) {
  return (
    <details open={defaultOpen} className="group">
      <summary className="flex min-h-8 list-none flex-wrap items-center gap-2 rounded-md hover:text-muted-foreground max-md:min-h-11 [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground group-open:rotate-90 motion-safe:transition-transform" />
        <span className="min-w-0 flex-1 basis-24 font-medium wrap-anywhere">{title}</span>
        {badge}
      </summary>
      <div className="grid gap-3 pt-2 pb-2 *:min-w-0">{children}</div>
    </details>
  );
}
