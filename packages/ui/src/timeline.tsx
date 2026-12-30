import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

export function Timeline({ children }: { children: ReactNode }) {
  return <ol>{children}</ol>;
}

type TimelineItemProps = { time: ReactNode; icon: LucideIcon; title: string; children?: ReactNode };

export function TimelineItem({ time, icon: Icon, title, children }: TimelineItemProps) {
  return (
    <li className="group grid grid-cols-[1rem_minmax(0,1fr)] gap-3 text-sm">
      <span className="flex flex-col items-center gap-1 pt-0.5">
        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="flex-1 border-l group-last:hidden" />
      </span>
      <div className="grid gap-1 pb-4 wrap-anywhere">
        <span className="font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">{time}</span>
        {children}
      </div>
    </li>
  );
}
