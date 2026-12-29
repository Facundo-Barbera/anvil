import type { LucideIcon } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { cn } from "./cn";

type LinkProps = {
  href: string;
  className?: string;
  children: ReactNode;
  "aria-label"?: string;
  "aria-current"?: "page";
};

type NavItem = { href: string; label: string; icon: LucideIcon; active: boolean; status?: string };

type AppShellProps = {
  link: ComponentType<LinkProps>;
  home: string;
  product: string;
  items: NavItem[];
  groups: { name: string; items: NavItem[] }[];
  account: ReactNode;
  children: ReactNode;
};

type NavProps = Pick<AppShellProps, "link" | "items"> & { label?: string; className: string; itemClass: string };

function Nav({ link: Link, label: name = "Main", items, className, itemClass }: NavProps) {
  return (
    <nav aria-label={name} className={className}>
      {items.map(({ href, label, icon: Icon, active, status }) => (
        <Link
          key={href}
          href={href}
          aria-current={active ? "page" : undefined}
          className={cn(
            "rounded-md text-sm text-foreground no-underline aria-[current]:bg-primary aria-[current]:font-medium aria-[current]:text-primary-foreground",
            itemClass,
          )}
        >
          <Icon aria-hidden className="size-4 shrink-0" />
          <span className="max-w-full truncate">{label}</span>
          {status && <span className="sr-only">{status}</span>}
        </Link>
      ))}
    </nav>
  );
}

export function AppShell({ link: Link, home, product, items, groups, account, children }: AppShellProps) {
  const brand = (
    <Link
      href={home}
      aria-label={`BiXKU ${product}`}
      className="inline-flex items-center gap-3 rounded-md p-1 font-medium text-foreground no-underline hover:underline"
    >
      <span className="logo w-30" />
      <span className="border-l border-input pl-3">{product}</span>
    </Link>
  );

  return (
    <div className="fixed inset-x-0 top-0 grid h-dvh grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-clip md:grid-cols-[14rem_minmax(0,1fr)] md:grid-rows-1">
      <a
        href="#main"
        className="sr-only rounded-md border border-input bg-card p-3 focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-30"
      >
        Skip to content
      </a>
      <div className="flex min-h-0 flex-col gap-6 border-r bg-card px-3 py-4 max-md:hidden">
        {brand}
        <Nav
          link={Link}
          items={items}
          className="grid gap-1"
          itemClass="flex min-h-8 items-center gap-2 px-2 py-1 hover:bg-accent"
        />
        <div className="relative -mx-2 grid min-h-0 flex-1 content-start gap-6 overflow-y-auto px-2 *:min-w-0">
          {groups.map(({ name, items: threads }) => (
            <section key={name} className="grid gap-1 *:min-w-0">
              <h2 className="truncate px-2 text-sm text-muted-foreground">{name}</h2>
              <Nav
                link={Link}
                label={name}
                items={threads}
                className="grid gap-1 *:min-w-0"
                itemClass="flex min-h-8 items-center gap-2 px-2 py-1 hover:bg-accent"
              />
            </section>
          ))}
        </div>
        <div className="grid gap-2">{account}</div>
      </div>
      <div className="flex items-center justify-between gap-2 border-b bg-card px-4 py-2 md:hidden">
        {brand}
        {account}
      </div>
      <main id="main" tabIndex={-1} className="relative min-w-0 overflow-y-auto outline-none has-[[data-fill]]:overflow-clip">
        <div className="grid max-w-288 gap-6 has-[[data-fill]]:h-full! has-[[data-fill]]:grid-rows-[minmax(0,1fr)]! has-[[data-fill]]:max-w-none! has-[[data-fill]]:p-0! px-4 pt-4 pb-8 *:min-w-0 md:gap-8 md:px-6 md:pt-6 md:pb-16">
          {children}
        </div>
      </main>
      <Nav
        link={Link}
        items={items}
        className="grid auto-cols-fr grid-flow-col gap-1 border-t bg-card p-2 pb-[max(--spacing(2),env(safe-area-inset-bottom))] md:hidden"
        itemClass="grid min-h-12 min-w-0 content-center justify-items-center gap-1"
      />
    </div>
  );
}
