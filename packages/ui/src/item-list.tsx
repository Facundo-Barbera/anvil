import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

export function ItemList({ children }: { children: ReactNode }) {
  return <ul className="border-t">{children}</ul>;
}

type ItemProps = { icon: LucideIcon; title: ReactNode; action?: ReactNode; children?: ReactNode };

export function Item({ icon: Icon, title, action, children }: ItemProps) {
  return (
    <li className="grid grid-cols-[1rem_minmax(0,1fr)] items-start gap-3 border-b py-3 md:grid-cols-[1rem_minmax(0,1fr)_auto]">
      <Icon aria-hidden className="mt-0.5 size-4" />
      <div className="grid gap-1 wrap-anywhere">
        <strong className="text-balance">{title}</strong>
        {children}
      </div>
      {action && <div className="flex flex-wrap items-center gap-2 max-md:col-start-2">{action}</div>}
    </li>
  );
}
