"use client";

import { AppShell } from "@anvil/ui/app-shell";
import { Button } from "@anvil/ui/button";
import { SidebarRow } from "@anvil/ui/sidebar";
import { ArrowLeft, Layers, Plus, Server, Settings } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import type { ThreadSummary } from "@/lib/delegation/sources";
import { sections } from "./settings/sections";
import { visit } from "./sidebar-state";
import { ThreadList } from "./thread-list";

const REFRESH_MS = 10_000;

const pages = [
  { href: "/plans", label: "Plans", icon: Layers },
  { href: "/machines", label: "Machines", icon: Server },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function Shell({ threads, children }: { threads: ThreadSummary[]; children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const inSettings = pathname.startsWith("/settings");

  useEffect(() => visit(threads, threads.find(({ id }) => pathname === `/threads/${id}`)), [threads, pathname]);
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) router.refresh();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [router]);

  return (
    <AppShell
      link={Link}
      home="/threads"
      product="anvil"
      open={open}
      onOpenChange={setOpen}
      action={
        <Button asChild aria-label="New thread">
          <Link href="/threads">
            <Plus aria-hidden />
          </Link>
        </Button>
      }
      sidebar={
        <div
          className="flex min-h-0 flex-1 flex-col gap-3"
          onClick={({ target }) => {
            if (target instanceof Element && target.closest("a")) setOpen(false);
          }}
        >
          <Button asChild>
            <Link href="/threads">
              {inSettings ? <ArrowLeft aria-hidden /> : <Plus aria-hidden />}
              {inSettings ? "Back to threads" : "New thread"}
            </Link>
          </Button>
          {inSettings ? (
            <nav aria-label="Settings" className="grid flex-1 content-start gap-1">
              {sections.map(({ href, label, icon }) => (
                <SidebarRow key={href} link={Link} href={href} label={label} icon={icon} active={pathname === href} />
              ))}
            </nav>
          ) : (
            <ThreadList threads={threads} />
          )}
          <nav aria-label="Pages" className="grid gap-0.5 border-t pt-2">
            {pages.map((page) => (
              <SidebarRow key={page.href} link={Link} {...page} active={pathname.startsWith(page.href)} />
            ))}
          </nav>
        </div>
      }
    >
      {children}
    </AppShell>
  );
}
