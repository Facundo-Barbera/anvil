"use client";

import { Button } from "@anvil/ui/button";
import { Choice } from "@anvil/ui/choice";
import { Input } from "@anvil/ui/field";
import { SidebarButton, SidebarGroup, SidebarRow } from "@anvil/ui/sidebar";
import { WholeLines } from "@anvil/ui/whole-lines";
import { ChevronDown, ChevronUp, ListFilter, Plus } from "lucide-react";
import { useState } from "react";
import type { ThreadSummary } from "@/lib/delegation/sources";
import { AppLink, useGoing } from "./going";
import { setOpen, useSidebarState } from "./sidebar-state";
import { useThreads } from "./thread-store";
import { lookOf } from "./threads/state-label";
import { When } from "./threads/when";

// How many threads of a project show at first. The rest are one click away.
const FEW = 8;

const works = ({ state }: ThreadSummary) => state === "queued" || state === "running";
const needsYou = ({ state, silentMs }: ThreadSummary) => state === "waiting" || silentMs !== null;

const filters: Record<string, (thread: ThreadSummary) => boolean> = {
  All: () => true,
  "Needs you": needsYou,
  Working: works,
  Failed: ({ state, stopped, notPushed }) => (state === "failed" && !stopped) || notPushed,
  Stopped: ({ stopped }) => stopped,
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
    const text = `${thread.title} ${thread.opening} ${thread.projectName ?? "No project"} ${thread.createdByName} ${thread.id}`.toLowerCase();
    return filters[filter](thread) && words.every((word) => text.includes(word));
  });

  const isOpen = (thread: ThreadSummary) => path === `/threads/${thread.id}`;
  const isNew = ({ id, state, stopped, updatedAt }: ThreadSummary) =>
    (state === "done" || state === "failed") && !stopped && since !== undefined && updatedAt > since && seen[id] !== updatedAt;

  const row = (thread: ThreadSummary) => {
    const { icon, word, short, busy } = lookOf(thread);
    const fresh = isNew(thread) && !isOpen(thread);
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
        strong={fresh || works(thread) || needsYou(thread)}
        active={isOpen(thread)}
        status={`${word}${fresh ? ", new" : ""}${by}`}
        end={short ?? (fresh ? "New" : <When at={thread.updatedAt} show="short" />)}
      />
    );
  };

  const group = (key: string, name: string, items: ThreadSummary[], project?: string) => {
    const shown = looking || (open[key] ?? true);
    const all = looking || (open[`${key}:all`] ?? false);
    const rows = all ? items : items.filter((thread, index) => index < FEW || works(thread) || isNew(thread) || isOpen(thread));
    const urgent = items.find(isNew) ?? items.find(works);
    return (
      <SidebarGroup
        key={key}
        name={name}
        count={items.length}
        status={urgent && (isNew(urgent) ? "New" : lookOf(urgent).short)}
        open={shown}
        onToggle={() => setOpen(key, !shown)}
        action={
          project !== undefined && (
            <Button asChild variant="ghost" aria-label={`New thread in ${name}`} className="max-md:min-w-11">
              <AppLink href={`/threads?project=${project}`}>
                <Plus aria-hidden />
              </AppLink>
            </Button>
          )
        }
      >
        {rows.map(row)}
        {!looking && items.length > FEW && (all || rows.length < items.length) && (
          <SidebarButton
            icon={all ? ChevronUp : ChevronDown}
            label={all ? "Show fewer" : `${items.length - rows.length} more`}
            onClick={() => setOpen(`${key}:all`, !all)}
          />
        )}
      </SidebarGroup>
    );
  };

  const waiting = found.filter(needsYou);
  const rest = found.filter((thread) => !needsYou(thread));
  return (
    <>
      <div className="flex items-center gap-1">
        <Input type="search" aria-label="Filter threads" placeholder="Filter threads" value={search} onChange={(event) => setSearch(event.target.value)} />
        <Choice
          label="Show"
          value={filter}
          onChange={setFilter}
          options={Object.entries(filters).map(([name, matches]) => ({ value: name, label: name, note: String(threads.filter(matches).length) }))}
          trigger={
            <>
              <ListFilter aria-hidden />
              {filter !== "All" && filter}
            </>
          }
          className="shrink-0"
        />
      </div>
      <nav aria-label="Threads" className="flex min-h-0 flex-1 flex-col">
        <WholeLines surface="bg-sidebar" className="grid content-start gap-4 *:min-w-0">
          {waiting.length > 0 && group("needs-you", "Needs you", waiting)}
          {[...Map.groupBy(rest, ({ projectId }) => projectId ?? "")].map(([project, items]) =>
            group(project, items[0].projectName ?? "No project", items, project),
          )}
          {found.length === 0 && (
            <p className="px-2 text-sm text-muted-foreground">{looking ? "No thread matches." : "Your threads show up here."}</p>
          )}
        </WholeLines>
      </nav>
    </>
  );
}
