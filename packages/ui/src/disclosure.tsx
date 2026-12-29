import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

const borders = {
  neutral: "border",
  strong: "border-2 border-foreground",
  dashed: "border border-dashed border-input",
};

type DisclosureProps = {
  title: string;
  badge?: ReactNode;
  border?: keyof typeof borders;
  defaultOpen?: boolean;
  children: ReactNode;
};

export function Disclosure({ title, badge, border = "neutral", defaultOpen, children }: DisclosureProps) {
  return (
    <details open={defaultOpen} className={`group rounded-lg bg-card ${borders[border]}`}>
      <summary className="flex min-h-12 list-none flex-wrap items-center gap-2 rounded-lg px-4 py-2 [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-4 shrink-0 group-open:rotate-90 motion-safe:transition-transform" />
        <span className="min-w-0 flex-1 basis-40 font-medium wrap-anywhere">{title}</span>
        {badge}
      </summary>
      <div className="grid gap-3 px-4 pt-1 pb-4 *:min-w-0">{children}</div>
    </details>
  );
}
