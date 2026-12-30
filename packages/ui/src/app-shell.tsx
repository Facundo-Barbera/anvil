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

export function AppShell({ link: Link, home, product, sidebar, action, open, onOpenChange, children }: AppShellProps) {
  const brand = (
    <Link
      href={home}
      aria-label={`BiXKU ${product}`}
      className="inline-flex items-center gap-3 rounded-md p-1 font-medium text-foreground no-underline hover:underline"
    >
      <span className="logo w-30 max-md:w-24" />
      <span className="border-l border-input pl-3">{product}</span>
    </Link>
  );

  return (
    <div className="fixed inset-x-0 top-0 grid h-dvh grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] overflow-clip md:grid-cols-[20rem_minmax(0,1fr)] md:grid-rows-1">
      <a
        href="#main"
        className="sr-only rounded-md border border-input bg-card p-3 focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-30"
      >
        Skip to content
      </a>
      <div className="flex min-h-0 flex-col gap-3 border-r bg-card p-3 max-md:hidden">
        {brand}
        {sidebar}
      </div>
      <div className="flex items-center justify-between gap-2 border-b bg-card px-4 py-2 md:hidden">
        <Dialog open={open} onOpenChange={onOpenChange}>
          <DialogTrigger asChild>
            <Button aria-label="Open the menu">
              <Menu aria-hidden />
            </Button>
          </DialogTrigger>
          <DialogContent side title="Threads and pages" tabIndex={-1} onOpenAutoFocus={(event) => event.preventDefault()}>
            {sidebar}
          </DialogContent>
        </Dialog>
        {brand}
        {action}
      </div>
      <main id="main" tabIndex={-1} className="relative min-w-0 overflow-y-auto outline-none has-[[data-fill]]:overflow-clip">
        <div className="grid max-w-288 gap-6 has-[[data-fill]]:h-full! has-[[data-fill]]:grid-rows-[minmax(0,1fr)]! has-[[data-fill]]:max-w-none! has-[[data-fill]]:p-0! px-4 pt-4 pb-8 *:min-w-0 md:gap-8 md:px-6 md:pt-6 md:pb-16">
          {children}
        </div>
      </main>
    </div>
  );
}
