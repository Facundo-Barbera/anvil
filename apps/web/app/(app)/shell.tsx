"use client";

import { AgentBridge } from "@anvil/ui/agent-bridge";
import { AppShell } from "@anvil/ui/app-shell";
import { Button } from "@anvil/ui/components/ui/button";
import { PageHeader } from "@anvil/ui/page-header";
import { SidebarButton, SidebarRow, SidebarSign } from "@anvil/ui/sidebar";
import { ArrowLeft, CircleAlert, Plus, Search, Workflow } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import type { ThreadSummary } from "@/lib/delegation/sources";
import type { Named } from "@anvil/server/threads/types";
import { FlowsScreen } from "./flows/flows-screen";
import { RunScreen } from "./flows/run-screen";
import { AppLink, Going, runIn, threadIn, useGoing } from "./going";
import { Jump } from "./jump";
import { lookNow } from "./look";
import { useNews } from "./news";
import { addressOf, pages } from "./pages";
import { RunStore, useRuns } from "./run-store";
import { sections } from "./settings/sections";
import { Shortcuts } from "./shortcuts";
import { takeSeen, useCollapsed } from "./sidebar-state";
import { filters, ThreadList } from "./thread-list";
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

type FrameProps = { projects: Named[]; collapsed: boolean; children: ReactNode };

function Frame({ projects, collapsed: left, children }: FrameProps) {
  const [collapsed, setCollapsed] = useCollapsed(left);
  const { path, layer, show, hide } = useGoing();
  const { threads, see } = useThreads();
  const { owed } = useRuns();
  useNews();
  const mac = useSyncExternalStore(never, () => navigator.platform.startsWith("Mac"), () => false);
  const shown = useRef(path);
  const inSettings = path.startsWith("/settings");
  const waiting = threads.filter(filters["Needs you"]);
  const plans = threads.filter(({ place, waitingFor }) => place === "plan" && waitingFor === "approval").length;
  const owedWords = owed === 1 ? "1 needs your answer" : `${owed} need your answer`;

  useEffect(() => {
    for (const { id, version } of takeSeen(threads)) see(id, version);
  }, [threads, see]);
  useEffect(() => {
    if (shown.current !== path) lookNow();
    shown.current = path;
  }, [path]);

  return (
    <>
      <AppShell
        link={AppLink}
        home="/threads"
        product="anvil"
        open={layer === "menu"}
        onOpenChange={(open) => (open ? show("menu") : hide())}
        action={
          <Button variant="ghost" aria-label="New thread" className="touch:min-w-11" render={<AppLink href="/threads" />}>
            <Plus aria-hidden />
          </Button>
        }
        collapsed={collapsed}
        onCollapsedChange={setCollapsed}
        mac={mac}
        signs={
          <>
            {waiting.length > 0 && (
              <SidebarSign
                link={AppLink}
                // The next one that is not open already.
                href={addressOf(waiting.find((thread) => addressOf(thread) !== path) ?? waiting[0])}
                label={waiting.length === 1 ? "1 thread needs you" : `${waiting.length} threads need you`}
                icon={CircleAlert}
                count={waiting.length}
              />
            )}
            {owed > 0 && <SidebarSign link={AppLink} href="/flows" label={`Flows. ${owedWords}`} icon={Workflow} count={owed} />}
          </>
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
                  {...(page.href === "/flows" && owed > 0 && { strong: true, count: owed, status: owedWords })}
                  {...(page.href === "/plans" && plans > 0 && { strong: true, count: plans, status: plans === 1 ? "1 waits for your decision" : `${plans} wait for your decision` })}
                />
              ))}
            </nav>
          </div>
        }
      >
        <Screen>{children}</Screen>
      </AppShell>
      <Jump projects={projects} open={layer === "jump"} onOpenChange={(open) => (open ? show("jump") : hide())} />
      <Shortcuts mac={mac} />
      <AgentBridge />
    </>
  );
}

type ShellProps = FrameProps & { threads: ThreadSummary[]; mark: string };

export function Shell({ threads, mark, projects, collapsed, children }: ShellProps) {
  return (
    <Going>
      <ThreadStore initial={threads} mark={mark}>
        <RunStore>
          <Frame projects={projects} collapsed={collapsed}>
            {children}
          </Frame>
        </RunStore>
      </ThreadStore>
    </Going>
  );
}
