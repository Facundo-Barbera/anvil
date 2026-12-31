"use client";

import { Menu as MenuIcon, PanelLeftClose, PanelLeftOpen, X } from "lucide-react";
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Brand, type BrandProps } from "./brand";
import { Button } from "./button";
import { cn } from "./cn";
import { Dialog, DialogClose, DialogContent } from "./dialog";
import { usePhone } from "./phone";

type AppShellProps = BrandProps & {
  sidebar: ReactNode;
  action: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Whether the sidebar beside the page is put away. A phone has its menu instead.
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  // What stays in sight while it is put away: what needs someone.
  signs: ReactNode;
  // Cmd is the key of a Mac, where Ctrl+B moves back a letter in a text field.
  mac: boolean;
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

// Says on the page whether a person points or moves with Tab, for the outline of boxes that scroll. See styles.css.
function usePointer() {
  useEffect(() => {
    const { dataset } = document.documentElement;
    const point = () => void (dataset.pointer = "");
    const tab = ({ key }: KeyboardEvent) => {
      if (key === "Tab") delete dataset.pointer;
    };
    addEventListener("pointerdown", point, true);
    addEventListener("keydown", tab, true);
    return () => {
      removeEventListener("pointerdown", point, true);
      removeEventListener("keydown", tab, true);
      delete dataset.pointer;
    };
  }, []);
}

// The button that puts the sidebar away, and its shortcut. The focus does not stay on what stops showing.
function useCollapsing({ collapsed, onCollapsedChange, mac }: Pick<AppShellProps, "collapsed" | "onCollapsedChange" | "mac">) {
  const column = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [said, setSaid] = useState("");
  const phone = usePhone();
  const toggle = (byKey: boolean) => {
    if (column.current?.contains(document.activeElement)) button.current?.focus();
    // The button says its own state. After the shortcut, the focus can be anywhere.
    setSaid(byKey ? `Sidebar ${collapsed ? "shown" : "hidden"}` : "");
    onCollapsedChange(!collapsed);
  };

  useEffect(() => {
    if (phone) return;
    const listen = (event: KeyboardEvent) => {
      const command = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (event.key.toLowerCase() !== "b" || !command || event.shiftKey || event.altKey) return;
      // What is open over the page gives the focus back to what opened it, which must still show then.
      if ((event.target as Element).closest("[role=dialog], [role=menu], [role=listbox]")) return;
      event.preventDefault();
      if (!event.repeat) toggle(true);
    };
    addEventListener("keydown", listen);
    return () => removeEventListener("keydown", listen);
  });

  return { column, button, said, toggle };
}

export function AppShell({ link, home, product, sidebar, action, open, onOpenChange, collapsed, onCollapsedChange, signs, mac, children }: AppShellProps) {
  const { column, button, said, toggle } = useCollapsing({ collapsed, onCollapsedChange, mac });
  usePointer();
  const content = useId();
  const shortcut = mac ? "Cmd+B" : "Ctrl+B";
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
        data-sidebar={collapsed ? "collapsed" : "open"}
        className={cn(
          "group/shell @container-size/shell fixed inset-x-0 top-0 flex h-dvh flex-col overflow-clip desk:grid desk:grid-rows-[minmax(0,1fr)] desk:pt-[env(safe-area-inset-top)] motion-safe:desk:transition-[grid-template-columns]",
          collapsed
            ? "desk:grid-cols-[3.25rem_minmax(0,1fr)] desk:touch:grid-cols-[3.875rem_minmax(0,1fr)]"
            : "desk:grid-cols-[16rem_minmax(0,1fr)] desk:xl:grid-cols-[20rem_minmax(0,1fr)]",
        )}
      >
        <a
          href="#main"
          className="sr-only rounded-md bg-card p-3 shadow-floating focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-30"
        >
          Skip to content
        </a>
        <div ref={column} className="flex min-h-0 flex-col gap-3 overflow-clip border-r bg-sidebar p-2 pt-3 pb-[max(--spacing(2),var(--safe-bottom))] phone:hidden">
          <div className="flex items-center">
            <div className={cn("flex min-w-0 flex-1 overflow-clip whitespace-nowrap [overflow-clip-margin:4px]", collapsed && "invisible")}>{brand}</div>
            {/* One button for both, so that the focus stays on it. */}
            <Button
              ref={button}
              variant="ghost"
              aria-label="Sidebar"
              aria-expanded={!collapsed}
              aria-controls={content}
              aria-keyshortcuts={mac ? "Meta+B" : "Control+B"}
              title={`${collapsed ? "Show" : "Hide"} the sidebar (${shortcut})`}
              onClick={() => toggle(false)}
              className="-my-0.5 aria-expanded:bg-transparent aria-expanded:text-muted-foreground touch:my-0 touch:min-w-11"
            >
              {collapsed ? <PanelLeftOpen aria-hidden /> : <PanelLeftClose aria-hidden />}
            </Button>
          </div>
          <span role="status" className="sr-only">
            {said}
          </span>
          <div className="relative flex min-h-0 flex-1 flex-col">
            {/* It keeps its width and stays on the page, so that it comes back as it was left. */}
            <div
              id={content}
              className={cn(
                "flex min-h-0 w-[calc(16rem-var(--spacing)*4-1px)] flex-1 flex-col motion-safe:transition-[opacity,visibility] xl:w-[calc(20rem-var(--spacing)*4-1px)]",
                collapsed && "invisible opacity-0",
              )}
            >
              {sidebar}
            </div>
            {collapsed && <div className="absolute inset-x-0 top-0 grid gap-1">{signs}</div>}
          </div>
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
          className="relative min-w-0 overflow-y-auto has-[[data-fill]]:overflow-clip phone:min-h-0 phone:flex-1 phone:pr-[env(safe-area-inset-right)] phone:pl-[env(safe-area-inset-left)]"
        >
          <div className="mx-auto grid max-w-256 gap-6 has-[[data-fill]]:h-full! has-[[data-fill]]:grid-rows-[minmax(0,1fr)]! has-[[data-fill]]:max-w-none! has-[[data-fill]]:p-0! px-4 pt-4 pb-[calc(--spacing(8)+var(--safe-bottom))] *:min-w-0 desk:gap-8 desk:px-8 desk:pt-10 desk:pb-16 desk:group-data-[sidebar=collapsed]/shell:max-w-324 has-[[data-wide]]:max-w-400!">
            {children}
          </div>
        </main>
      </div>
    </MenuContext>
  );
}
