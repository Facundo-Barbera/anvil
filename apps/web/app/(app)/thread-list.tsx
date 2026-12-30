"use client";

import { Button } from "@anvil/ui/button";
import { Input, Select } from "@anvil/ui/field";
import { SidebarGroup, SidebarRow } from "@anvil/ui/sidebar";
import { Plus } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { ThreadSummary } from "@/lib/delegation/sources";
import { AppLink, useGoing } from "./going";
import { setOpen, useSidebarState } from "./sidebar-state";
import { useThreads } from "./thread-store";
import { lookOf } from "./threads/state-label";
import { dayOf, When } from "./threads/when";

const works = ({ state }: ThreadSummary) => state === "queued" || state === "running";
const needsYou = ({ state, silentMs }: ThreadSummary) => state === "waiting" || silentMs !== null;
const wentWrong = ({ state, notPushed }: ThreadSummary) => state === "failed" || notPushed;

const filters: Record<string, (thread: ThreadSummary) => boolean> = {
  All: () => true,
  "Needs you": needsYou,
  Working: works,
  Failed: wentWrong,
  Finished: (thread) => !works(thread) && !needsYou(thread),
};

export function ThreadList() {
  const { path } = useGoing();
  const { threads, load, views } = useThreads();
  const { since, seen, open } = useSidebarState();
  const [filter, setFilter] = useState("All");
  const [search, setSearch] = useState("");
  const words = search.toLowerCase().split(/\s+/);
  const looking = filter !== "All" || search.trim() !== "";
  const found = threads.filter((thread) => {
    const text = `${thread.title} ${thread.projectName ?? "No project"} ${thread.createdByName} ${thread.id}`.toLowerCase();
    return filters[filter](thread) && words.every((word) => text.includes(word));
  });

  const isOpen = (thread: ThreadSummary) => path === `/threads/${thread.id}`;
  const isNew = ({ id, state, updatedAt }: ThreadSummary) =>
    (state === "done" || state === "failed") && since !== undefined && updatedAt > since && seen[id] !== updatedAt;

  const row = (thread: ThreadSummary) => {
    const { icon, word, busy } = lookOf(thread);
    const fresh = isNew(thread);
    const by = thread.createdByName === "you" ? "" : `, by ${thread.createdByName}`;
    return (
      <SidebarRow
        key={thread.id}
        link={AppLink}
        onReach={() => views[thread.id] === undefined && void load(thread.id)}
        href={`/threads/${thread.id}`}
        label={thread.title}
        icon={icon}
        busy={busy}
        active={isOpen(thread)}
        time={<When at={thread.updatedAt} show="short" />}
        {...(fresh || works(thread) || needsYou(thread) ? { detail: `${word}${fresh ? ", new" : ""}${by}` } : { status: word })}
      />
    );
  };

  const group = (key: string, name: string, items: ThreadSummary[], opened: boolean, content: () => ReactNode, project?: string) => {
    const shown = looking || (open[key] ?? opened);
    const urgent = items.find(needsYou) ?? items.find(isNew) ?? items.find(works);
    const look = urgent && lookOf(urgent);
    return (
      <SidebarGroup
        key={key}
        name={name}
        count={items.length}
        icon={look?.icon}
        status={look?.word}
        open={shown}
        onToggle={() => setOpen(key, !shown)}
        action={
          project !== undefined && (
            <Button asChild aria-label={`New thread in ${name}`} className="border-transparent bg-transparent px-2">
              <AppLink href={`/threads?project=${project}`}>
                <Plus aria-hidden />
              </AppLink>
            </Button>
          )
        }
      >
        {content()}
      </SidebarGroup>
    );
  };

  const waiting = found.filter(needsYou);
  const rest = found.filter((thread) => !needsYou(thread));
  return (
    <>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
        <Input type="search" aria-label="Search threads" placeholder="Search threads" value={search} onChange={(event) => setSearch(event.target.value)} />
        <Select aria-label="Show" value={filter} onChange={(event) => setFilter(event.target.value)}>
          {Object.entries(filters).map(([name, matches]) => (
            <option key={name} value={name}>
              {name} {threads.filter(matches).length}
            </option>
          ))}
        </Select>
      </div>
      <nav aria-label="Threads" className="relative -mx-1 grid min-h-0 flex-1 content-start gap-3 overflow-y-auto px-1 *:min-w-0">
        {waiting.length > 0 && group("needs-you", "Needs you", waiting, true, () => waiting.map(row))}
        {[...Map.groupBy(rest, ({ projectId }) => projectId ?? "")].map(([project, items]) => {
          const active = items.filter((thread) => works(thread) || isNew(thread) || isOpen(thread));
          const finished = items.filter((thread) => !active.includes(thread));
          return group(project, items[0].projectName ?? "No project", items, true, () => (
            <>
              {active.map(row)}
              {finished.length > 0 &&
                group(`${project}:finished`, "Finished", finished, false, () =>
                  [...Map.groupBy(finished, ({ updatedAt }) => dayOf(updatedAt))].map(([day, ended]) => (
                    <section key={day} aria-label={day} className="grid gap-0.5 *:min-w-0">
                      <h3 className="px-2 pt-2 text-xs text-muted-foreground">{day}</h3>
                      {ended.map(row)}
                    </section>
                  )),
                )}
            </>
          ), project);
        })}
        {found.length === 0 && (
          <p className="px-2 text-sm text-muted-foreground">{looking ? "No thread matches." : "Your threads show up here."}</p>
        )}
      </nav>
    </>
  );
}
