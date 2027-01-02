"use client";

import { Button } from "@anvil/ui/button";
import { Choice } from "@anvil/ui/choice";
import { Input } from "@anvil/ui/field";
import { SidebarButton, SidebarFact, SidebarGroup, SidebarRow } from "@anvil/ui/sidebar";
import { UndoBar } from "@anvil/ui/undo";
import { AlarmClock, Archive, Check, ChevronDown, ChevronUp, ListFilter, LoaderCircle, OctagonX, Pin, Plus, Workflow, type LucideIcon } from "lucide-react";
import { useState } from "react";
import type { ThreadSummary } from "@/lib/delegation/sources";
import { AppLink, useGoing } from "./going";
import { addressOf } from "./pages";
import { setOpen, useSidebarState } from "./sidebar-state";
import { useThreads } from "./thread-store";
import { until } from "./threads/place";
import { lookOf } from "./threads/state-label";
import { SettleButton, ThreadMenu } from "./threads/thread-menu";
import { When } from "./threads/when";

// How many threads of a project show at first. The rest are one click away.
const FEW = 8;
// New results show beyond those, but only the newest: a bot can leave hundreds that nobody opens, and each row costs time.
const NEW = 30;

const works = ({ state }: ThreadSummary) => state === "queued" || state === "running";
const failed = ({ state, stopped, notPushed }: ThreadSummary) => (state === "failed" && !stopped) || notPushed;
const needsYou = ({ state, silentMs, stalledSince }: ThreadSummary) => state === "waiting" || silentMs !== null || stalledSince !== null;

const now = "Current";
const tests = "Tests";
const among = (matches: (thread: ThreadSummary) => boolean) => (thread: ThreadSummary) => thread.place === "current" && matches(thread);

export const filters: Record<string, (thread: ThreadSummary) => boolean> = {
  [now]: among(() => true),
  "Needs you": among(needsYou),
  Working: among(works),
  Failed: among(failed),
  Stopped: among(({ stopped }) => stopped),
  Finished: among((thread) => !works(thread) && !needsYou(thread)),
  Snoozed: ({ place }) => place === "snoozed",
  Settled: ({ place }) => place === "settled",
  [tests]: ({ place }) => place === "rehearsal",
};

const newest = (one: string | null, other: string | null) => Date.parse(other ?? "") - Date.parse(one ?? "");

type Group = { key: string; name: string; items: ThreadSummary[]; icon?: LucideIcon; project?: string; folded?: boolean };

export function ThreadList() {
  const { path } = useGoing();
  const { threads, load, views, moved, rehearsals, showRehearsals } = useThreads();
  const { open } = useSidebarState();
  const [filter, setFilter] = useState(now);
  const [search, setSearch] = useState("");
  const words = search.toLowerCase().split(/\s+/);
  const searching = search.trim() !== "";
  const looking = filter !== now || searching;
  const found = threads.filter((thread) => {
    const { place } = thread;
    // What was put away is folded, and a thread of a recipe is only found by its words. What is only a plan is in Plans.
    const shown = filter !== now ? filters[filter](thread) : place !== "rehearsal" && place !== "plan" && (searching || place !== "run");
    const text = `${thread.title} ${thread.opening} ${thread.projectName ?? "No project"} ${thread.createdByName} ${thread.id}`.toLowerCase();
    return shown && words.every((word) => text.includes(word));
  });

  const isLatest = ({ id, updatedAt }: ThreadSummary) => {
    const view = views[id];
    return view !== undefined && (view === null || view.thread.updatedAt >= updatedAt);
  };
  const isOpen = (thread: ThreadSummary) => path === `/threads/${thread.id}`;
  const isNew = (thread: ThreadSummary) => thread.unread && thread.place !== "settled" && !isOpen(thread);

  const row = (thread: ThreadSummary) => {
    const { icon, word, busy } = lookOf(thread);
    const fresh = isNew(thread);
    const { snoozedUntil } = thread;
    const where = thread.settledAt ? ", settled" : snoozedUntil ? `, snoozed until ${until(snoozedUntil)}` : thread.pinned ? ", pinned" : "";
    const by = thread.createdByName === "you" ? "" : `, by ${thread.createdByName}`;
    return (
      <SidebarRow
        key={thread.id}
        link={AppLink}
        onReach={() => !isLatest(thread) && void load(thread.id)}
        href={addressOf(thread)}
        label={thread.title}
        icon={icon}
        busy={busy}
        strong={fresh || works(thread) || needsYou(thread)}
        active={isOpen(thread)}
        status={`${word}${fresh ? ", new" : ""}${where}${by}`}
        fresh={fresh}
        end={
          snoozedUntil ? until(snoozedUntil) : thread.state === "done" && !fresh && <When at={thread.updatedAt} show="short" />
        }
        actions={
          <>
            <SettleButton thread={thread} className="hidden group-focus-within/row:inline-flex group-hover/row:inline-flex touch:hidden!" />
            <ThreadMenu thread={thread} />
          </>
        }
      />
    );
  };

  // What works, and what ended and nobody looked at yet. If there is no such result, when the last one ended, so that
  // opening a thread does not move the list.
  const summaryOf = (items: ThreadSummary[], folded?: boolean) => {
    const working = items.filter((thread) => works(thread) && !needsYou(thread)).length;
    const ended = items
      .filter((thread) => thread.state === "done" || failed(thread))
      .sort((one, other) => newest(one.updatedAt, other.updatedAt));
    const fresh = ended.filter(isNew);
    const results = [
      { icon: Check, word: "finished", of: fresh.filter((thread) => !failed(thread)) },
      { icon: OctagonX, word: "failed", of: fresh.filter(failed) },
    ].filter(({ of }) => of.length);
    const last = !folded && !results.length && ended[0];
    if (!working && !results.length && !last) return null;
    return (
      <>
        {working > 0 && (
          <SidebarFact icon={LoaderCircle} busy strong>
            {working} working
          </SidebarFact>
        )}
        {results.map(({ icon, word, of }) => (
          <SidebarFact key={word} icon={icon} strong>
            {of.length} {word}, <When at={of[0].updatedAt} />
          </SidebarFact>
        ))}
        {last && (
          <SidebarFact icon={failed(last) ? OctagonX : Check}>
            last {failed(last) ? "failed" : "finished"} <When at={last.updatedAt} />
          </SidebarFact>
        )}
      </>
    );
  };

  const group = ({ key, name, items, icon, project, folded }: Group) => {
    if (!items.length) return null;
    const shown = looking || (open[key] ?? !folded);
    const all = looking || (open[`${key}:all`] ?? false);
    const fresh = new Set(items.filter(isNew).slice(0, NEW));
    const rows = all ? items : items.filter((thread, index) => index < FEW || works(thread) || fresh.has(thread) || isOpen(thread));
    const rest = items.length - rows.length;
    return (
      <SidebarGroup
        key={key}
        name={name}
        icon={icon}
        count={items.length}
        summary={summaryOf(items, folded)}
        open={shown}
        onToggle={() => setOpen(key, !shown)}
        action={
          project !== undefined && (
            <Button asChild variant="ghost" aria-label={`New thread in ${name}`} className="touch:min-w-11">
              <AppLink href={`/threads?project=${project}`}>
                <Plus aria-hidden />
              </AppLink>
            </Button>
          )
        }
      >
        {(shown ? rows : items.filter(isOpen)).map(row)}
        {shown && !looking && items.length > FEW && (all || rest > 0) && (
          <SidebarButton
            icon={all ? ChevronUp : ChevronDown}
            label={all ? "Show fewer" : `${rest} more`}
            onClick={() => setOpen(`${key}:all`, !all)}
          />
        )}
      </SidebarGroup>
    );
  };

  const at = (place: ThreadSummary["place"]) => found.filter((thread) => thread.place === place);
  const current = found.filter(({ place }) => place === "current" || place === "rehearsal").sort((one, other) => newest(one.lastAt, other.lastAt));
  const loose = current.filter((thread) => !needsYou(thread) && !thread.pinned);
  const groups: Group[] = [
    { key: "needs-you", name: "Needs you", items: current.filter(needsYou) },
    { key: "pinned", name: "Pinned", icon: Pin, items: current.filter((thread) => thread.pinned && !needsYou(thread)) },
    ...[...Map.groupBy(loose, ({ projectId }) => projectId ?? "")].map(([project, items]) => ({
      key: project,
      name: items[0].projectName ?? "No project",
      items,
      project,
    })),
    { key: "runs", name: "Recipe runs", icon: Workflow, items: at("run") },
    { key: "snoozed", name: "Snoozed", icon: AlarmClock, folded: true, items: at("snoozed").sort((one, other) => newest(other.snoozedUntil, one.snoozedUntil)) },
    { key: "settled", name: "Settled", icon: Archive, folded: true, items: at("settled").sort((one, other) => newest(one.settledAt, other.settledAt)) },
  ];
  const countOf = (name: string) => (name === tests && rehearsals !== "here" ? undefined : String(threads.filter(filters[name]).length));
  const nothing =
    filter === tests && rehearsals !== "here" ? "Looking for the tests." : looking ? "No thread matches." : "Your threads show up here.";
  return (
    <>
      <div className="flex items-center gap-1">
        <Input type="search" aria-label="Filter threads" placeholder="Filter threads" value={search} onChange={(event) => setSearch(event.target.value)} />
        <Choice
          label="Show"
          value={filter}
          onChange={(next) => {
            setFilter(next);
            if (next === tests) showRehearsals();
          }}
          options={Object.keys(filters).map((name) => ({ value: name, label: name, note: countOf(name) }))}
          trigger={
            <>
              <ListFilter aria-hidden />
              {filter !== now && filter}
            </>
          }
          className="shrink-0"
        />
      </div>
      <nav aria-label="Threads" className="relative grid min-h-0 flex-1 content-start gap-4 overflow-y-auto overscroll-contain *:min-w-0 phone:gap-2">
        {groups.map(group)}
        {found.length === 0 && <p className="px-2 text-sm text-muted-foreground">{nothing}</p>}
      </nav>
      <UndoBar done={moved} className="sticky bottom-2 z-10" />
    </>
  );
}
