"use client";

import { AppShell } from "@anvil/ui/app-shell";
import { Button } from "@anvil/ui/button";
import { PageHeader } from "@anvil/ui/page-header";
import { SidebarRow } from "@anvil/ui/sidebar";
import { ArrowLeft, Layers, Plus, Server, Settings } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ThreadSummary } from "@/lib/delegation/sources";
import { AppLink, Going, threadIn, useGoing } from "./going";
import { sections } from "./settings/sections";
import { visit } from "./sidebar-state";
import { ThreadList } from "./thread-list";
import { ThreadStore, useThreads } from "./thread-store";
import { ThreadScreen } from "./threads/[id]/thread-screen";

const pages = [
  { href: "/plans", label: "Plans", icon: Layers },
  { href: "/machines", label: "Machines", icon: Server },
  { href: "/settings", label: "Settings", icon: Settings },
];

function Screen({ children }: { children: ReactNode }) {
  const { path, arrived } = useGoing();
  const thread = threadIn(path);
  if (thread) return <ThreadScreen key={thread} id={decodeURIComponent(thread)} />;
  if (arrived) return children;
  const label = [...sections, ...pages].find(({ href }) => href === path)?.label ?? "New thread";
  return (
    <>
      <PageHeader title={label} />
      <p role="status" className="text-sm text-muted-foreground">
        Opening
      </p>
    </>
  );
}

function Frame({ children }: { children: ReactNode }) {
  const { path } = useGoing();
  const { threads, refresh } = useThreads();
  const [open, setOpen] = useState(false);
  const shown = useRef(path);
  const inSettings = path.startsWith("/settings");

  useEffect(() => visit(threads, threads.find(({ id }) => path === `/threads/${id}`)), [threads, path]);
  useEffect(() => {
    if (shown.current !== path) void refresh();
    shown.current = path;
  }, [path, refresh]);

  return (
    <AppShell
      link={AppLink}
      home="/threads"
      product="anvil"
      open={open}
      onOpenChange={setOpen}
      action={
        <Button asChild aria-label="New thread">
          <AppLink href="/threads">
            <Plus aria-hidden />
          </AppLink>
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
            <AppLink href="/threads">
              {inSettings ? <ArrowLeft aria-hidden /> : <Plus aria-hidden />}
              {inSettings ? "Back to threads" : "New thread"}
            </AppLink>
          </Button>
          {inSettings ? (
            <nav aria-label="Settings" className="grid flex-1 content-start gap-1">
              {sections.map(({ href, label, icon }) => (
                <SidebarRow key={href} link={AppLink} href={href} label={label} icon={icon} active={path === href} />
              ))}
            </nav>
          ) : (
            <ThreadList />
          )}
          <nav aria-label="Pages" className="grid gap-0.5 border-t pt-2">
            {pages.map((page) => (
              <SidebarRow key={page.href} link={AppLink} {...page} active={path.startsWith(page.href)} />
            ))}
          </nav>
        </div>
      }
    >
      <Screen>{children}</Screen>
    </AppShell>
  );
}

export function Shell({ threads, children }: { threads: ThreadSummary[]; children: ReactNode }) {
  return (
    <Going>
      <ThreadStore initial={threads}>
        <Frame>{children}</Frame>
      </ThreadStore>
    </Going>
  );
}
