import { ChevronRight, Circle, type LucideIcon } from "lucide-react";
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

const line =
  "relative flex min-h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm text-foreground no-underline hover:bg-tint touch:min-h-11";

type SidebarRowProps = {
  link: SidebarLink;
  href: string;
  label: string;
  icon: LucideIcon;
  active: boolean;
  busy?: boolean;
  // Something here asks to be looked at.
  strong?: boolean;
  // Nobody looked at it yet. It has a dot, which `status` has to put in words.
  fresh?: boolean;
  status?: string;
  // A phone keeps its width for the label.
  end?: ReactNode;
  // How many things wait there, also on a phone.
  count?: number;
  // Buttons beside the link.
  actions?: ReactNode;
  onReach?: () => void;
};

// The open row has a bar at its start and heavier text, so that it does not depend on its color.
export function SidebarRow({ link: Link, href, label, icon: Icon, active, busy, strong, fresh, status, end, count, actions, onReach }: SidebarRowProps) {
  const row = (
    <Link
      href={href}
      onPointerEnter={onReach}
      onFocus={onReach}
      title={status ? `${label}. ${status}` : label}
      aria-current={active ? "page" : undefined}
      className={cn(
        line,
        strong && "font-medium",
        "aria-[current]:bg-tint-strong aria-[current]:font-medium aria-[current]:before:absolute aria-[current]:before:inset-y-1.5 aria-[current]:before:left-0 aria-[current]:before:w-0.5 aria-[current]:before:bg-ring",
      )}
    >
      <Icon aria-hidden className={cn("size-4 shrink-0", !active && !strong && "text-muted-foreground", busy && "motion-safe:animate-spin")} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {status && <span className="sr-only">{status}</span>}
      {/* Without motion the icon stands still, so a word says it. */}
      {busy && <span aria-hidden className="shrink-0 text-xs font-normal text-muted-foreground motion-safe:hidden">Running</span>}
      {fresh && <Circle aria-hidden className="size-2 shrink-0 fill-current" />}
      {end && <span className="shrink-0 text-xs font-normal text-muted-foreground phone:hidden">{end}</span>}
      {count !== undefined && <span className="shrink-0 text-xs font-medium">{count}</span>}
    </Link>
  );
  if (!actions) return row;
  return (
    <div className="group/row flex min-w-0 items-center">
      {row}
      {actions}
    </div>
  );
}

export function SidebarButton({ icon: Icon, label, end, onClick }: Pick<SidebarRowProps, "icon" | "label" | "end"> & { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={cn(line, "text-muted-foreground hover:text-foreground")}>
      <Icon aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {end && <span className="shrink-0 text-xs text-muted-foreground">{end}</span>}
    </button>
  );
}

// What needs someone, while the sidebar is put away: an icon and a number, and the words for them in its name.
export function SidebarSign({ link: Link, href, label, icon: Icon, count }: Pick<SidebarRowProps, "link" | "href" | "label" | "icon"> & { count: number }) {
  return (
    <Link
      href={href}
      title={label}
      aria-label={label}
      className="grid min-h-11 justify-items-center content-center gap-0.5 rounded-md text-xs font-medium text-foreground no-underline hover:bg-tint"
    >
      <Icon aria-hidden className="size-4" />
      {count}
    </Link>
  );
}

type SidebarGroupProps = {
  name: string;
  icon?: LucideIcon;
  count: number;
  open: boolean;
  onToggle: () => void;
  // What to know about the group while it is closed.
  status?: string;
  action?: ReactNode;
  // What shows now, also while it is closed.
  children: ReactNode;
};

export function SidebarGroup({ name, icon: Icon, count, open, onToggle, status, action, children }: SidebarGroupProps) {
  return (
    <section aria-label={name} className="grid gap-px *:min-w-0">
      <div className="flex items-center">
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="flex min-h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 text-left text-xs text-muted-foreground hover:text-foreground touch:min-h-11"
        >
          {Icon && <Icon aria-hidden className="size-3.5 shrink-0" />}
          <span className="truncate font-medium">{name}</span>
          <span>{count}</span>
          <ChevronRight aria-hidden className={cn("size-3 shrink-0 motion-safe:transition-transform", open && "rotate-90")} />
          {!open && status && <span className="ml-auto truncate">{status}</span>}
        </button>
        {action}
      </div>
      {children}
    </section>
  );
}
