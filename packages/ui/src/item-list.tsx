import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "./lib/utils";

export function ItemList({ children }: { children: ReactNode }) {
  return <ul className="divide-y">{children}</ul>;
}

type ItemProps = { icon: LucideIcon; busy?: boolean; title: ReactNode; action?: ReactNode; children?: ReactNode };

export function Item({ icon: Icon, busy, title, action, children }: ItemProps) {
  return (
    <li className="grid grid-cols-[1rem_minmax(0,1fr)] items-start gap-3 py-4 desk:grid-cols-[1rem_minmax(0,1fr)_auto]">
      <Icon aria-hidden className={cn("mt-0.5 size-4 text-muted-foreground touch:has-[+div>strong>.target]:mt-3.5", busy && "motion-safe:animate-spin")} />
      <div className="grid gap-1 wrap-anywhere">
        <strong className="font-medium text-balance">{title}</strong>
        {children}
      </div>
      {action && <div className="flex flex-wrap items-center gap-2 phone:col-start-2">{action}</div>}
    </li>
  );
}
