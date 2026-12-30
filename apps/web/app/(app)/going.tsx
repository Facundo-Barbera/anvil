"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useMemo, useState, type ComponentProps, type ReactNode } from "react";

type Way = { path: string; arrived: boolean; go: (href: string) => void; leave: (href: string) => void };

const Context = createContext<Way>({ path: "", arrived: true, go: () => {}, leave: () => {} });

export const useGoing = () => useContext(Context);

// The screen changes with the click. The address follows when the router is done.
export function Going({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [from, setFrom] = useState(pathname);
  const [target, setTarget] = useState<string | null>(null);
  if (from !== pathname) {
    setFrom(pathname);
    setTarget(null);
  }
  const leave = useCallback((href: string) => setTarget(href.split("?")[0]), []);
  const go = useCallback(
    (href: string) => {
      leave(href);
      router.push(href);
    },
    [leave, router],
  );
  const path = target ?? pathname;
  const value = useMemo(() => ({ path, arrived: path === pathname, go, leave }), [path, pathname, go, leave]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export const threadIn = (path: string) => /^\/threads\/([^/]+)$/.exec(path)?.[1];

// Threads are drawn from the store, so only the other pages are worth fetching ahead.
export function AppLink({ href, ...props }: Omit<ComponentProps<typeof Link>, "href"> & { href: string }) {
  const { leave } = useGoing();
  return <Link href={href} prefetch={!threadIn(href)} onNavigate={() => leave(href)} {...props} />;
}
