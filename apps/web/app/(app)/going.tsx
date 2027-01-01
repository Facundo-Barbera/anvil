"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ComponentProps, type ReactNode } from "react";

// What opens over a page and closes with Back.
type Layer = "menu" | "jump" | "shortcuts" | "details";

type Way = {
  path: string;
  arrived: boolean;
  go: (href: string) => void;
  leave: (href: string) => void;
  layer: Layer | null;
  show: (layer: Layer) => void;
  hide: () => void;
  // The file that is open over all of that, see file-group.tsx.
  file: string | null;
  view: (file: string | null) => void;
};

const Context = createContext<Way | null>(null);

export function useGoing() {
  const way = useContext(Context);
  if (!way) throw new Error("There is no way to go from here");
  return way;
}

export const threadIn = (path: string) => /^\/threads\/([^/]+)$/.exec(path)?.[1];

export const runIn = (path: string) => /^\/flows\/([^/]+)$/.exec(path)?.[1];

// The browser draws these by itself, from what it keeps.
const isDrawn = (href: string) => threadIn(href) !== undefined || href === "/flows" || runIn(href) !== undefined;

const isHere = (href: string) => href === location.pathname + location.search;

// The screen changes with the click. The address follows when the router is done, and at once for what the browser
// draws by itself.
//
// An open layer has an entry of its own in the history, so that Back closes it and stays on the page. Closing it in any
// other way goes back too, and going somewhere takes the place of that entry. A file can be open over a layer, and Back
// then leaves the layer there.
export function Going({ children }: { children: ReactNode }) {
  // Null only in the folder pages, which is not the app.
  const pathname = usePathname()!;
  const router = useRouter();
  const [from, setFrom] = useState(pathname);
  const [target, setTarget] = useState<string | null>(null);
  const [layer, setLayer] = useState<Layer | null>(null);
  const [file, setFile] = useState<string | null>(null);
  if (from !== pathname) {
    setFrom(pathname);
    setTarget(null);
  }

  useEffect(() => {
    // The page was loaded again with a layer open, and it is closed now.
    if (history.state?.layer || history.state?.file) history.back();
    const moved = ({ state }: PopStateEvent) => {
      setLayer(state?.layer ?? null);
      setFile(state?.file ?? null);
      setTarget(null);
    };
    addEventListener("popstate", moved);
    return () => removeEventListener("popstate", moved);
  }, []);

  const show = useCallback(
    (next: Layer) => {
      history[layer || file ? "replaceState" : "pushState"]({ layer: next }, "");
      setLayer(next);
      setFile(null);
    },
    [layer, file],
  );
  const hide = useCallback(() => {
    if (!layer) return;
    setLayer(null);
    history.back();
  }, [layer]);

  const view = useCallback(
    (next: string | null) => {
      setFile(next);
      if (next) history[file ? "replaceState" : "pushState"]({ layer, file: next }, "");
      else if (file) history.back();
    },
    [layer, file],
  );

  const leave = useCallback((href: string) => {
    setTarget(href.split("?")[0]);
    setLayer(null);
    setFile(null);
  }, []);
  const go = useCallback(
    (href: string) => {
      if (isHere(href)) return hide();
      leave(href);
      const over = layer || file;
      if (isDrawn(href)) history[over ? "replaceState" : "pushState"](null, "", href);
      else router[over ? "replace" : "push"](href);
    },
    [layer, file, hide, leave, router],
  );

  const path = target ?? pathname;
  const value = useMemo(
    () => ({ path, arrived: path === pathname, go, leave, layer, show, hide, file, view }),
    [path, pathname, go, leave, layer, show, hide, file, view],
  );
  return <Context value={value}>{children}</Context>;
}

// Threads and flows are drawn from a store, so only the other pages are worth fetching ahead, and only once somebody is
// about to open one: each of them is a whole page for the server.
export function AppLink({ href, onPointerEnter, onFocus, ...props }: Omit<ComponentProps<typeof Link>, "href"> & { href: string }) {
  const { go, leave, layer } = useGoing();
  const [reached, setReached] = useState(false);
  return (
    <Link
      href={href}
      prefetch={reached && !isDrawn(href)}
      onPointerEnter={(event) => {
        setReached(true);
        onPointerEnter?.(event);
      }}
      onFocus={(event) => {
        setReached(true);
        onFocus?.(event);
      }}
      replace={layer !== null}
      onNavigate={(event) => {
        if (!isDrawn(href) && !isHere(href)) return leave(href);
        event.preventDefault();
        go(href);
      }}
      {...props}
    />
  );
}
