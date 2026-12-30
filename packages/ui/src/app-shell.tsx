import { Menu } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "./button";
import { Dialog, DialogContent, DialogTrigger } from "./dialog";
import type { SidebarLink } from "./sidebar";

type AppShellProps = {
  link: SidebarLink;
  home: string;
  product: string;
  sidebar: ReactNode;
  action: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
};

export function Brand({ link: Link, home, product }: Pick<AppShellProps, "link" | "home" | "product">) {
  return (
    <Link
      href={home}
      aria-label={`BiXKU ${product}`}
      className="inline-flex items-center gap-2 self-start rounded-md p-1 text-sm font-medium text-foreground no-underline"
    >
      <span className="logo w-22" />
      <span className="border-l pl-2 text-muted-foreground">{product}</span>
    </Link>
  );
}

export function AppShell({ link, home, product, sidebar, action, open, onOpenChange, children }: AppShellProps) {
  return (
    <div className="fixed inset-x-0 top-0 grid h-dvh grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] overflow-clip md:grid-cols-[16rem_minmax(0,1fr)] md:grid-rows-1 xl:grid-cols-[20rem_minmax(0,1fr)]">
      <a
        href="#main"
        className="sr-only rounded-md bg-card p-3 shadow-floating focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-30"
      >
        Skip to content
      </a>
      <div className="flex min-h-0 flex-col gap-3 border-r bg-sidebar p-2 pt-3 max-md:hidden">
        <Brand link={link} home={home} product={product} />
        {sidebar}
      </div>
      <div className="flex items-center justify-between gap-2 bg-sidebar px-2 py-1 md:hidden">
        <Dialog open={open} onOpenChange={onOpenChange}>
          <DialogTrigger asChild>
            <Button variant="ghost" aria-label="Open the menu" className="min-w-11">
              <Menu aria-hidden />
            </Button>
          </DialogTrigger>
          <DialogContent side title="Threads and pages" tabIndex={-1} onOpenAutoFocus={(event) => event.preventDefault()}>
            {sidebar}
          </DialogContent>
        </Dialog>
        <Brand link={link} home={home} product={product} />
        {action}
      </div>
      <main id="main" tabIndex={-1} className="relative min-w-0 overflow-y-auto outline-none has-[[data-fill]]:overflow-clip">
        <div className="mx-auto grid max-w-256 gap-6 has-[[data-fill]]:h-full! has-[[data-fill]]:grid-rows-[minmax(0,1fr)]! has-[[data-fill]]:max-w-none! has-[[data-fill]]:p-0! px-4 pt-4 pb-8 *:min-w-0 md:gap-8 md:px-8 md:pt-10 md:pb-16">
          {children}
        </div>
      </main>
    </div>
  );
}
