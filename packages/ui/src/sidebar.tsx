import { ChevronRight, type LucideIcon } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { cn } from "./cn";

export type SidebarLink = ComponentType<{
  href: string;
  className?: string;
  children: ReactNode;
  onPointerEnter?: () => void;
  onFocus?: () => void;
  title?: string;
  "aria-label"?: string;
  "aria-current"?: "page";
}>;

type SidebarRowProps = {
  link: SidebarLink;
  href: string;
  label: string;
  icon: LucideIcon;
  active: boolean;
  busy?: boolean;
  status?: string;
  detail?: string;
  time?: ReactNode;
  onReach?: () => void;
};

export function SidebarRow({ link: Link, href, label, icon: Icon, active, busy, status, detail, time, onReach }: SidebarRowProps) {
  return (
    <Link
      href={href}
      onPointerEnter={onReach}
      onFocus={onReach}
      title={label}
      aria-current={active ? "page" : undefined}
      className="group grid min-h-8 grid-cols-[1rem_minmax(0,1fr)_auto] content-center items-center gap-x-2 rounded-md px-2 py-1 text-sm text-foreground no-underline hover:bg-accent aria-[current]:bg-primary aria-[current]:text-primary-foreground max-md:min-h-11"
    >
      <Icon aria-hidden className={cn("size-4", busy && "motion-safe:animate-spin")} />
      <span className={cn("truncate", detail && "font-medium")}>{label}</span>
      <span className="text-xs text-muted-foreground group-aria-[current]:text-inherit">{time}</span>
      {status && <span className="sr-only">{status}</span>}
      {detail && <span className="col-span-2 col-start-2 truncate text-xs text-muted-foreground group-aria-[current]:text-inherit">{detail}</span>}
    </Link>
  );
}

type SidebarGroupProps = {
  name: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  icon?: LucideIcon;
  status?: string;
  action?: ReactNode;
  children: ReactNode;
};

export function SidebarGroup({ name, count, open, onToggle, icon: Icon, status, action, children }: SidebarGroupProps) {
  return (
    <section aria-label={name} className="grid gap-0.5 *:min-w-0">
      <div className="flex items-center">
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-sm text-muted-foreground hover:bg-accent hover:text-foreground max-md:min-h-11"
        >
          <ChevronRight aria-hidden className={cn("size-4 shrink-0 motion-safe:transition-transform", open && "rotate-90")} />
          <span className="truncate">{name}</span>
          <span className="ml-auto flex items-center gap-1">
            {!open && Icon && <Icon aria-hidden className="size-4" />}
            {!open && status && <span className="sr-only">{status}</span>}
            {count}
          </span>
        </button>
        {action}
      </div>
      {open && children}
    </section>
  );
}
