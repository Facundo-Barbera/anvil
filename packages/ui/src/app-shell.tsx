"use client";

import { Menu as MenuIcon, X } from "lucide-react";
import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import { Brand, type BrandProps } from "./brand";
import { Button } from "./button";
import { Dialog, DialogClose, DialogContent } from "./dialog";

type AppShellProps = BrandProps & {
  sidebar: ReactNode;
  action: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
};

type Menu = { open: boolean; show: (from: HTMLElement) => void };

const MenuContext = createContext<Menu>({ open: false, show: () => {} });

// Opens the sidebar where it does not fit beside the page. A page that fills the screen puts it in its own bar.
export function MenuButton() {
  const { open, show } = useContext(MenuContext);
  return (
    <Button
      variant="ghost"
      aria-label="Open the menu"
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={({ currentTarget }) => show(currentTarget)}
      className="touch:min-w-11 desk:hidden"
    >
      <MenuIcon aria-hidden />
    </Button>
  );
}

// An iPhone draws its keyboard over the page and moves the page behind it. This keeps the shell in the part that shows.
function useVisibleArea() {
  const shell = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const fit = () => {
      const { style } = shell.current!;
      // A person who zooms in also sees less, but there the page has to stay as it is.
      const covered = view.scale < 1.01 && innerHeight - view.height > 100;
      style.top = covered ? `${view.offsetTop}px` : "";
      style.height = covered ? `${view.height}px` : "";
      style.setProperty("--safe-bottom", covered ? "0px" : null);
    };
    view.addEventListener("resize", fit);
    view.addEventListener("scroll", fit);
    return () => {
      view.removeEventListener("resize", fit);
      view.removeEventListener("scroll", fit);
    };
  }, []);
  return shell;
}

export function AppShell({ link, home, product, sidebar, action, open, onOpenChange, children }: AppShellProps) {
  const shell = useVisibleArea();
  const opener = useRef<HTMLElement>(null);
  const brand = <Brand link={link} home={home} product={product} />;
  const show = (from: HTMLElement) => {
    opener.current = from;
    onOpenChange(true);
  };
  return (
    <MenuContext value={{ open, show }}>
      <div
        ref={shell}
        className="group/shell @container-size/shell fixed inset-x-0 top-0 flex h-dvh flex-col overflow-clip desk:grid desk:grid-cols-[16rem_minmax(0,1fr)] desk:grid-rows-[minmax(0,1fr)] desk:pt-[env(safe-area-inset-top)] desk:xl:grid-cols-[20rem_minmax(0,1fr)]"
      >
        <a
          href="#main"
          className="sr-only rounded-md bg-card p-3 shadow-floating focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-30"
        >
          Skip to content
        </a>
        <div className="flex min-h-0 flex-col gap-3 border-r bg-sidebar p-2 pt-3 pb-[max(--spacing(2),var(--safe-bottom))] phone:hidden">
          {brand}
          {sidebar}
        </div>
        <div className="flex items-center justify-between gap-2 bg-sidebar pt-[env(safe-area-inset-top)] pr-[max(--spacing(1),env(safe-area-inset-right))] pl-[max(--spacing(1),env(safe-area-inset-left))] group-has-[[data-fill]]/shell:hidden desk:hidden">
          <MenuButton />
          {brand}
          {action}
        </div>
        <Dialog open={open} onOpenChange={onOpenChange}>
          <DialogContent
            side
            title="Threads and pages"
            tabIndex={-1}
            onOpenAutoFocus={(event) => {
              // The menu itself, and no field in it, which would open the keyboard of a phone. The focus cannot stay on
              // the button, because the page behind the menu is hidden from a screen reader.
              event.preventDefault();
              (event.target as HTMLElement).focus();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              opener.current?.focus();
            }}
          >
            <div className="flex items-center justify-between">
              {brand}
              <DialogClose asChild>
                <Button variant="ghost" aria-label="Close the menu" className="touch:min-w-11">
                  <X aria-hidden />
                </Button>
              </DialogClose>
            </div>
            {sidebar}
          </DialogContent>
        </Dialog>
        <main
          id="main"
          tabIndex={-1}
          className="relative min-w-0 overflow-y-auto outline-none has-[[data-fill]]:overflow-clip phone:min-h-0 phone:flex-1 phone:pr-[env(safe-area-inset-right)] phone:pl-[env(safe-area-inset-left)]"
        >
          <div className="mx-auto grid max-w-256 gap-6 has-[[data-fill]]:h-full! has-[[data-fill]]:grid-rows-[minmax(0,1fr)]! has-[[data-fill]]:max-w-none! has-[[data-fill]]:p-0! px-4 pt-4 pb-[calc(--spacing(8)+var(--safe-bottom))] *:min-w-0 desk:gap-8 desk:px-8 desk:pt-10 desk:pb-16">
            {children}
          </div>
        </main>
      </div>
    </MenuContext>
  );
}
