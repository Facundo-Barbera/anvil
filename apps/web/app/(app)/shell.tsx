"use client";

import { AppShell } from "@anvil/ui/app-shell";
import { Button } from "@anvil/ui/button";
import { PageHeader } from "@anvil/ui/page-header";
import { SidebarButton, SidebarRow } from "@anvil/ui/sidebar";
import { ArrowLeft, Plus, Search } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import type { Named, ThreadSummary } from "@/lib/delegation/sources";
import { FlowsScreen } from "./flows/flows-screen";
import { RunScreen } from "./flows/run-screen";
import { AppLink, Going, runIn, threadIn, useGoing } from "./going";
import { Jump } from "./jump";
import { pages } from "./pages";
import { RunStore, useRuns } from "./run-store";
import { sections } from "./settings/sections";
import { takeSeen } from "./sidebar-state";
import { ThreadList } from "./thread-list";
import { ThreadStore, useThreads } from "./thread-store";
import { ThreadScreen } from "./threads/[id]/thread-screen";

function Screen({ children }: { children: ReactNode }) {
  const { path, arrived } = useGoing();
  const thread = threadIn(path);
  if (thread) return <ThreadScreen key={thread} id={decodeURIComponent(thread)} />;
  const run = runIn(path);
  if (run || path === "/flows") {
    return (
      <>
        <title>Flows - anvil</title>
        {run ? <RunScreen key={run} id={decodeURIComponent(run)} /> : <FlowsScreen />}
      </>
    );
  }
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
  const { path, layer, show, hide } = useGoing();
  const { threads, refresh, see } = useThreads();
  const { owed } = useRuns();
  const mac = useSyncExternalStore(never, () => navigator.platform.startsWith("Mac"), () => false);
  const shown = useRef(path);
  const inSettings = path.startsWith("/settings");

  useEffect(() => {
    for (const { id, version } of takeSeen(threads)) see(id, version);
  }, [threads, see]);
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
        open={layer === "menu"}
        onOpenChange={(open) => (open ? show("menu") : hide())}
        action={
          <Button asChild variant="ghost" aria-label="New thread" className="touch:min-w-11">
            <AppLink href="/threads">
              <Plus aria-hidden />
            </AppLink>
          </Button>
        }
        sidebar={
          <div className="flex min-h-0 flex-1 flex-col gap-3 phone:gap-2">
            <div className="grid gap-px phone:grid-cols-[minmax(0,1fr)_auto]">
              {inSettings ? (
                <SidebarRow link={AppLink} href="/threads" label="Back to threads" icon={ArrowLeft} active={false} />
              ) : (
                <SidebarRow link={AppLink} href="/threads" label="New thread" icon={Plus} active={path === "/threads"} />
              )}
              <SidebarButton
                icon={Search}
                label="Go to"
                end={<kbd className="phone:hidden">{mac ? "Cmd K" : "Ctrl K"}</kbd>}
                onClick={() => show("jump")}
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
            <nav aria-label="Pages" className="grid gap-px border-t pt-2 phone:grid-cols-2 phone:pt-1">
              {pages.map((page) => (
                <SidebarRow
                  key={page.href}
                  link={AppLink}
                  {...page}
                  active={!inSettings && path.startsWith(page.href)}
                  {...(page.href === "/flows" && owed > 0 && { strong: true, count: owed, status: owed === 1 ? "1 needs your answer" : `${owed} need your answer` })}
                />
              ))}
            </nav>
          </div>
        }
      >
        <Screen>{children}</Screen>
      </AppShell>
      <Jump projects={projects} open={layer === "jump"} onOpenChange={(open) => (open ? show("jump") : hide())} />
    </>
  );
}

type ShellProps = { threads: ThreadSummary[]; projects: Named[]; children: ReactNode };

export function Shell({ threads, projects, children }: ShellProps) {
  return (
    <Going>
      <ThreadStore initial={threads}>
        <RunStore>
          <Frame projects={projects}>{children}</Frame>
        </RunStore>
      </ThreadStore>
    </Going>
  );
}
