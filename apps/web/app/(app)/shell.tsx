"use client";

import { AppShell } from "@anvil/ui/app-shell";
import { Button } from "@anvil/ui/button";
import { PageHeader } from "@anvil/ui/page-header";
import { SidebarButton, SidebarRow } from "@anvil/ui/sidebar";
import { ArrowLeft, Plus, Search } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Named, ThreadSummary } from "@/lib/delegation/sources";
import { AppLink, Going, threadIn, useGoing } from "./going";
import { Jump } from "./jump";
import { pages } from "./pages";
import { sections } from "./settings/sections";
import { visit } from "./sidebar-state";
import { ThreadList } from "./thread-list";
import { ThreadStore, useThreads } from "./thread-store";
import { ThreadScreen } from "./threads/[id]/thread-screen";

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

const never = () => () => {};

function Frame({ projects, children }: { projects: Named[]; children: ReactNode }) {
  const { path } = useGoing();
  const { threads, refresh } = useThreads();
  const [open, setOpen] = useState(false);
  const [jumping, setJumping] = useState(false);
  const mac = useSyncExternalStore(never, () => navigator.platform.startsWith("Mac"), () => false);
  const shown = useRef(path);
  const inSettings = path.startsWith("/settings");

  useEffect(() => visit(threads, threads.find(({ id }) => path === `/threads/${id}`)), [threads, path]);
  useEffect(() => {
    if (shown.current !== path) void refresh();
    shown.current = path;
  }, [path, refresh]);

  return (
    <>
      <AppShell
        link={AppLink}
        home="/threads"
        product="anvil"
        open={open}
        onOpenChange={setOpen}
        action={
          <Button asChild variant="ghost" aria-label="New thread" className="min-w-11">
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
            <div className="grid gap-px">
              {inSettings ? (
                <SidebarRow link={AppLink} href="/threads" label="Back to threads" icon={ArrowLeft} active={false} />
              ) : (
                <SidebarRow link={AppLink} href="/threads" label="New thread" icon={Plus} active={path === "/threads"} />
              )}
              <SidebarButton
                icon={Search}
                label="Go to"
                end={<kbd className="max-md:hidden">{mac ? "Cmd K" : "Ctrl K"}</kbd>}
                onClick={() => {
                  setOpen(false);
                  setJumping(true);
                }}
              />
            </div>
            {inSettings ? (
              <nav aria-label="Settings" className="grid flex-1 content-start gap-px">
                {sections.map(({ href, label, icon }) => (
                  <SidebarRow key={href} link={AppLink} href={href} label={label} icon={icon} active={path === href} />
                ))}
              </nav>
            ) : (
              <ThreadList />
            )}
            <nav aria-label="Pages" className="grid gap-px border-t pt-2">
              {pages.map((page) => (
                <SidebarRow key={page.href} link={AppLink} {...page} active={!inSettings && path.startsWith(page.href)} />
              ))}
            </nav>
          </div>
        }
      >
        <Screen>{children}</Screen>
      </AppShell>
      <Jump projects={projects} open={jumping} onOpenChange={setJumping} />
    </>
  );
}

type ShellProps = { threads: ThreadSummary[]; projects: Named[]; children: ReactNode };

export function Shell({ threads, projects, children }: ShellProps) {
  return (
    <Going>
      <ThreadStore initial={threads}>
        <Frame projects={projects}>{children}</Frame>
      </ThreadStore>
    </Going>
  );
}
