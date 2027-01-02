"use client";

import { Button } from "@anvil/ui/components/ui/button";
import type { Option } from "@anvil/ui/choice";
import { DataTable } from "@anvil/ui/data-table";
import { Input } from "@anvil/ui/components/ui/input";
import { Notice } from "@anvil/ui/notice";
import { StatusBadge } from "@anvil/ui/status-badge";
import { UndoBar } from "@anvil/ui/undo";
import { Archive, ArchiveRestore, ArrowDown, ArrowUp, BookOpen, FilterX, Layers, LayoutTemplate, MessageSquare, Workflow } from "lucide-react";
import { useRouter } from "next/navigation";
import { startTransition, useEffect, useOptimistic, useRef, useState, type ComponentProps, type ReactNode } from "react";
import type { ListedPlan, PlanList, PlanState, PlanView } from "@/lib/plans/list";
import { shortTitle } from "@anvil/server/threads/title";
import { runLook } from "../flows/looks";
import { AppLink } from "../going";
import { PageTurner } from "../page-turner";
import { Pick } from "../pick";
import { useRuns } from "../run-store";
import { useThreads } from "../thread-store";
import { When } from "../threads/when";
import { archive } from "./actions";
import { ListState, stateNames } from "./list-state";
import type { ListedMockup } from "./mockups/listed";

// A search waits for the next letter.
const SETTLE_MS = 200;
const UNDO_MS = 10_000;

const start: PlanView = {
  search: "", project: "all", state: "all", author: "all", updated: "any", kept: "current", group: "none", sort: "updated", order: "down", page: 0, size: 25,
};
// What decides which plans there are, and not how they are shown.
const filters = ["search", "project", "state", "author", "updated"] as const;

// The view is in the address, so it is still there after a plan was opened, and a link shows the same.
function addressOf(view: PlanView) {
  const parts = Object.entries(view).filter(([key, value]) => value !== start[key as keyof PlanView]);
  return parts.length ? `/plans?${new URLSearchParams(parts.map(([key, value]) => [key, String(value)]))}` : "/plans";
}

const none = "No project";
const counted = (plans: number) => `${plans} ${plans === 1 ? "plan" : "plans"}`;

// The months since the plan that changed longest ago, the newest first.
function dateOptions({ since, at }: PlanList): Option[] {
  const [first, last] = [new Date(since ?? at), new Date(at)];
  const count = (last.getUTCFullYear() - first.getUTCFullYear()) * 12 + last.getUTCMonth() - first.getUTCMonth() + 1;
  return [
    { value: "any", label: "Any time" },
    { value: "1", label: "Last 24 hours" },
    ...["7", "30", "90"].map((days) => ({ value: days, label: `Last ${days} days` })),
    ...Array.from({ length: count }, (_, back) => {
      const month = new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth() - back, 1));
      return { value: month.toISOString().slice(0, 7), label: month.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }) };
    }),
  ];
}

// The run of a plan as the browser knows it now, or as it was when the list was loaded.
function LinkedRun({ plan }: { plan: ListedPlan }) {
  const { runs } = useRuns();
  const { threads } = useThreads();
  const known = runs?.find(({ id }) => id === plan.run_id);
  if (!plan.run_id || !plan.run_state) {
    // Written by hand, and nothing worked on it yet.
    if (threads.find(({ id }) => id === plan.id)?.place === "plan") return <span className="text-muted-foreground">Not started</span>;
    return (
      <AppLink href={`/threads/${plan.id}`} className="inline-flex items-center gap-1.5 touch:min-h-11">
        <MessageSquare aria-hidden className="size-4 shrink-0" />
        Thread
      </AppLink>
    );
  }
  const { word } = runLook(known ?? { state: plan.run_state, asks: [], plans: [], stuck: false, stalledSince: null });
  const title = known?.title ?? shortTitle(plan.run_title ?? "Flow");
  return (
    <span className="grid gap-0.5 phone:flex phone:flex-wrap phone:items-center phone:gap-x-2">
      <AppLink href={`/flows/${plan.run_id}`} title={title} className="inline-flex items-start gap-1.5 touch:min-h-11 touch:items-center">
        <Workflow aria-hidden className="mt-0.5 size-4 shrink-0 touch:mt-0" />
        <span className="line-clamp-2">{title}</span>
      </AppLink>
      <span className="text-muted-foreground">
        {plan.is_step ? "Step of this flow. " : ""}
        {word}
      </span>
    </span>
  );
}

// What a mockup says in the columns of the plans. It belongs to a plan, which its row leads to as well.
const mockupCells: Record<string, (mockup: ListedMockup) => ReactNode> = {
  Plan: ({ href, title }) => <AppLink href={href} className="inline-flex items-center font-medium touch:min-h-11">{title}</AppLink>,
  Project: ({ project }) => project ?? none,
  State: ({ kind }) => <StatusBadge icon={kind === "Mockup" ? LayoutTemplate : BookOpen}>{kind}</StatusBadge>,
  "Run or flow": ({ plan }) => (
    <AppLink href={`/plans/${plan.id}`} title={plan.title} className="inline-flex items-start gap-1.5 touch:min-h-11 touch:items-center">
      <Layers aria-hidden className="mt-0.5 size-4 shrink-0 touch:mt-0" />
      <span className="line-clamp-2">
        <span className="desk:hidden">Plan: </span>
        {plan.title}
      </span>
    </AppLink>
  ),
};

export function PlanTable({ list, mockups, view: stored }: { list: PlanList; mockups: ListedMockup[]; view: PlanView }) {
  const router = useRouter();
  const [view, setView] = useOptimistic(stored);
  // Plans that were just archived or brought back, until the list says so itself.
  const [moved, setMoved] = useOptimistic<Record<string, boolean>>({});
  const [done, setDone] = useState<ComponentProps<typeof UndoBar>["done"]>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const wanted = useRef(stored);
  const search = useRef<HTMLInputElement>(null);
  const typing = useRef<ReturnType<typeof setTimeout>>(undefined);
  const forgetting = useRef<ReturnType<typeof setTimeout>>(undefined);

  // The address can also change from outside, such as with Back or the menu.
  useEffect(() => {
    wanted.current = stored;
    if (search.current && document.activeElement !== search.current) search.current.value = stored.search;
  }, [stored]);
  useEffect(
    () => () => {
      clearTimeout(typing.current);
      clearTimeout(forgetting.current);
    },
    [],
  );

  // Anything but another page starts at the first one.
  const change = (part: Partial<PlanView>) => {
    const next = { ...wanted.current, page: 0, ...part };
    wanted.current = next;
    startTransition(() => {
      setView(next);
      router.replace(addressOf(next), { scroll: false });
    });
  };
  const clear = () => {
    clearTimeout(typing.current);
    if (search.current) search.current.value = "";
    change(Object.fromEntries(filters.map((key) => [key, start[key]])));
  };

  const put = (plan: ListedPlan, archived: boolean) =>
    startTransition(async () => {
      setMoved((now) => ({ ...now, [plan.id]: archived }));
      setFailure(null);
      const { error } = await archive(plan.id, archived).catch(() => ({ error: "anvil could not be reached. Try again." }));
      clearTimeout(forgetting.current);
      // What is set after a wait is only part of the same change when it says so again.
      startTransition(() => {
        setFailure(error ?? null);
        setDone(error ? null : { text: `${archived ? "Archived" : "Brought back"}: ${plan.title}`, undo: () => put(plan, !archived) });
      });
      forgetting.current = setTimeout(() => setDone(null), UNDO_MS);
    });

  // Words start at A, versions and dates at the highest, and states at what waits for somebody.
  const sortBy = (sort: PlanView["sort"]) =>
    change({ sort, order: sort === view.sort ? (view.order === "down" ? "up" : "down") : ["version", "updated"].includes(sort) ? "down" : "up" });

  const isArchived = ({ id, archived_at }: ListedPlan) => moved[id] ?? archived_at !== null;
  const plans = list.plans.filter((plan) => stored.kept === "all" || isArchived(plan) === (stored.kept === "archived"));

  // A card of a phone says most of it in one line below the title, so that many plans fit.
  const columns: ComponentProps<typeof DataTable<ListedPlan, PlanView["sort"]>>["columns"] = [
    {
      header: "Plan",
      sort: "title",
      onSmall: "title",
      cell: (plan) => (
        <span className="grid gap-0.5">
          <AppLink href={`/plans/${plan.id}`} title={plan.title} className="inline-flex items-center font-medium touch:min-h-11">
            <span className="line-clamp-2">{plan.title}</span>
          </AppLink>
          <span className="text-muted-foreground desk:hidden">
            {plan.project ?? none}, by {plan.author === "you" ? "you" : plan.author_name}, version {plan.version}, <When at={plan.updated_at} />
          </span>
          {isArchived(plan) && (
            <span className="inline-flex items-center gap-1.5 text-muted-foreground">
              <Archive aria-hidden className="size-3.5 shrink-0" />
              Archived
            </span>
          )}
        </span>
      ),
    },
    { header: "Project", sort: "project", onSmall: "hidden", cell: ({ project }) => project ?? none },
    { header: "Author", sort: "author", onSmall: "hidden", cell: ({ author_name }) => author_name },
    { header: "State", sort: "state", onSmall: "plain", cell: (plan) => <ListState plan={plan} /> },
    { header: "Version", sort: "version", numeric: true, onSmall: "hidden", cell: ({ version }) => version },
    { header: "Run or flow", onSmall: "plain", cell: (plan) => <LinkedRun plan={plan} /> },
    { header: "Updated", sort: "updated", onSmall: "hidden", cell: ({ updated_at }) => <When at={updated_at} /> },
    {
      header: "Archive",
      onSmall: "plain",
      cell: (plan) => {
        const archived = isArchived(plan);
        if (plan.state !== "finished") return null;
        const [Icon, label] = archived ? [ArchiveRestore, "Bring back"] : [Archive, "Archive"];
        return (
          <Button variant="secondary" aria-label={`${label}: ${plan.title}`} onClick={() => put(plan, !archived)} className="whitespace-nowrap">
            <Icon aria-hidden />
            {label}
          </Button>
        );
      },
    },
  ];
  const Order = view.order === "down" ? ArrowDown : ArrowUp;
  const from = list.page * stored.size;
  const filtered = filters.some((key) => view[key] !== start[key]);
  const all = { value: "all", label: "All" };

  return (
    <section aria-label="All plans" className="grid gap-3 *:min-w-0">
      {failure && <Notice kind="error" title={failure} />}
      <div role="search" aria-label="Plans" className="flex flex-wrap items-center gap-2">
        <Input
          ref={search}
          type="search"
          aria-label="Search the plans"
          placeholder="Search"
          maxLength={100}
          defaultValue={stored.search}
          onChange={({ target }) => {
            clearTimeout(typing.current);
            typing.current = setTimeout(() => change({ search: target.value.trim() }), SETTLE_MS);
          }}
          className="desk:w-44"
        />
        <Pick
          label="Project"
          options={[all, ...list.projects.map(({ id, name }) => ({ value: id ?? "none", label: name ?? none }))]}
          value={view.project}
          onChange={(project) => change({ project })}
        />
        <Pick
          label="State"
          options={[all, ...Object.entries(stateNames).map(([value, label]) => ({ value, label, note: String(list.states[value as PlanState] ?? 0) }))]}
          value={view.state}
          onChange={(state) => change({ state: state as PlanView["state"] })}
        />
        <Pick
          label="Author"
          options={[all, ...list.authors.map(({ id, name }) => ({ value: id, label: name }))]}
          value={view.author}
          onChange={(author) => change({ author })}
        />
        <Pick label="Updated" options={dateOptions(list)} value={view.updated} onChange={(updated) => change({ updated })} />
        <Pick
          label="Show"
          options={[
            { value: "current", label: "Current" },
            { value: "archived", label: "Archived" },
            { value: "all", label: "All" },
          ]}
          value={view.kept}
          onChange={(kept) => change({ kept: kept as PlanView["kept"] })}
        />
        <Pick
          label="Group"
          options={[
            { value: "none", label: "None" },
            { value: "project", label: "By project" },
          ]}
          value={view.group}
          onChange={(group) => change({ group: group as PlanView["group"] })}
        />
        {/* Cards have no headers to press. */}
        <div className="flex flex-wrap gap-2 desk:hidden">
          <Pick
            label="Sort"
            options={columns.flatMap(({ header, sort }) => (sort ? [{ value: sort, label: header }] : []))}
            value={view.sort}
            onChange={(sort) => sort !== view.sort && sortBy(sort as PlanView["sort"])}
          />
          <Button variant="secondary" onClick={() => sortBy(view.sort)}>
            <Order aria-hidden />
            {view.order === "down" ? "Descending" : "Ascending"}
          </Button>
        </div>
        {filtered && (
          <Button variant="ghost" onClick={clear}>
            <FilterX aria-hidden />
            Clear filters
          </Button>
        )}
      </div>
      <DataTable<ListedPlan | ListedMockup, PlanView["sort"]>
        label="Plans"
        fixed
        stacked
        rows={[...mockups, ...plans]}
        rowKey={(row) => ("href" in row ? row.href : row.id)}
        sort={{ by: view.sort, down: view.order === "down", onSort: sortBy }}
        groupOf={
          stored.group === "project"
            ? (row) => {
                if ("href" in row) return { key: "mockups", label: "Mockups" };
                const { project_id } = row;
                const project = list.projects.find(({ id }) => id === project_id);
                return {
                  key: project_id ?? "none",
                  label: (
                    <>
                      {project?.name ?? none} <span className="font-normal text-muted-foreground">{counted(project?.plans ?? 0)}</span>
                    </>
                  ),
                };
              }
            : undefined
        }
        columns={columns.map((column) => ({ ...column, cell: (row) => ("href" in row ? (mockupCells[column.header]?.(row) ?? null) : column.cell(row)) }))}
      />
      <PageTurner page={list.page} size={stored.size} total={list.total} onTurn={change}>
        {list.total === 0 ? (mockups.length ? "Only mockups match." : "No plan matches.") : `${from + 1} to ${from + list.plans.length} of ${counted(list.total)}.`}
        {stored.kept === "current" && list.archived > 0 && (
          <>
            {" "}
            <Button variant="link" onClick={() => change({ kept: "archived" })} className="text-foreground">
              {list.archived} archived
            </Button>
          </>
        )}
      </PageTurner>
      <UndoBar done={done} className="sticky bottom-4 z-20" />
    </section>
  );
}
