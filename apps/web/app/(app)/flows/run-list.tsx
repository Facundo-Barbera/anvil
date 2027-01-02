"use client";

import { Button } from "@anvil/ui/button";
import { EmptyState } from "@anvil/ui/empty-state";
import { ItemList } from "@anvil/ui/item-list";
import { StatusBadge } from "@anvil/ui/status-badge";
import { CircleCheck, Play, RotateCw } from "lucide-react";
import { isOpen } from "@anvil/server/recipes/steps";
import type { RunSummary } from "@/lib/recipes/view";
import { Elapsed } from "../elapsed";
import { AppLink } from "../going";
import { useRuns } from "../run-store";
import { When } from "../threads/when";
import { runLook } from "./looks";

export function Run({ run }: { run: RunSummary }) {
  const { icon, word, busy } = runLook(run);
  const { views, load } = useRuns();
  const reach = (id: string) => () => views[id] === undefined && void load(id);
  const open = isOpen(run);
  const newer = run.supersededBy;
  const Newer = newer?.state === "done" ? CircleCheck : RotateCw;
  return (
    <li className="grid gap-0.5 py-2 wrap-anywhere">
      <strong className="font-medium">
        <AppLink href={`/flows/${run.id}`} className="target" onPointerEnter={reach(run.id)} onFocus={reach(run.id)}>
          {run.title}
        </AppLink>
      </strong>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
        <span className="flex text-foreground">
          <StatusBadge icon={icon} busy={busy} tone={["Needs you", "Stuck", "No progress"].includes(word) ? "attention" : run.state === "failed" ? "problem" : "neutral"}>
            {word}
          </StatusBadge>
        </span>
        <span>{run.projectName}</span>
        <span>by {run.by}</span>
        <span>
          {open ? "going for " : "took "}
          <Elapsed from={run.createdAt} to={open ? null : run.updatedAt} />, started <When at={run.createdAt} />
        </span>
      </p>
      {run.now.length > 0 && <p className="text-sm">Now: {run.now.join(", ")}</p>}
      {run.failure && (
        // It can have the end of a log. The page of the run shows all of it.
        <p className="line-clamp-3 text-sm">
          {run.failure.step && `At “${run.failure.step}”: `}
          {run.failure.reason}
        </p>
      )}
      {newer && (
        <p className="text-sm">
          <AppLink
            href={`/flows/${newer.id}`}
            className="target inline-flex"
            onPointerEnter={reach(newer.id)}
            onFocus={reach(newer.id)}
          >
            {/* The tint is inside, so that it stays small where the link is as high as a finger needs. */}
            <span className="inline-flex items-center gap-1.5 rounded-md bg-tint-strong px-2 py-0.5">
              <Newer aria-hidden className="size-4 shrink-0" />
              {newer.label === "Resolved" ? "Resolved in newer run" : newer.label}
            </span>
          </AppLink>
        </p>
      )}
    </li>
  );
}

export function RunList({ runs }: { runs: RunSummary[] }) {
  const { setTab } = useRuns();
  if (!runs.length) {
    return (
      <EmptyState title="No runs yet" description="A flow runs several threads and checks in order, and asks you when it needs a decision.">
        <Button variant="primary" onClick={() => setTab("start")}>
          <Play aria-hidden />
          Start one
        </Button>
      </EmptyState>
    );
  }
  const groups = [
    ["Going on", runs.filter(isOpen)],
    ["Ended", runs.filter((run) => !isOpen(run))],
  ] as const;
  return groups.map(
    ([title, items]) =>
      items.length > 0 && (
        <section key={title} className="grid gap-1">
          <h2>{title}</h2>
          <ItemList>
            {items.map((run) => (
              <Run key={run.id} run={run} />
            ))}
          </ItemList>
        </section>
      ),
  );
}
