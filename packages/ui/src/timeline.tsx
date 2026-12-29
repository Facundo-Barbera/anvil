import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

export function Timeline({ children }: { children: ReactNode }) {
  return <ol>{children}</ol>;
}

type TimelineItemProps = { time: ReactNode; icon: LucideIcon; title: string; children?: ReactNode };

export function TimelineItem({ time, icon: Icon, title, children }: TimelineItemProps) {
  return (
    <li className="group grid grid-cols-[6rem_1rem_minmax(0,1fr)] gap-3">
      <span className="text-muted-foreground">{time}</span>
      <span className="flex flex-col items-center gap-1 pt-0.5">
        <Icon aria-hidden className="size-4 shrink-0" />
        <span className="flex-1 border-l border-input group-last:hidden" />
      </span>
      <div className="grid gap-1 pb-4 wrap-anywhere">
        <strong>{title}</strong>
        {children}
      </div>
    </li>
  );
}
