"use client";

import { Button } from "@anvil/ui/button";
import { EmptyState } from "@anvil/ui/empty-state";
import { Item, ItemList } from "@anvil/ui/item-list";
import { Play } from "lucide-react";
import { isOpen } from "@/lib/recipes/steps";
import type { RunSummary } from "@/lib/recipes/view";
import { AppLink } from "../going";
import { useRuns } from "../run-store";
import { When } from "../threads/when";
import { runLook } from "./looks";

export function Run({ run }: { run: RunSummary }) {
  const { icon, word, busy } = runLook(run);
  const { views, load } = useRuns();
  const reach = () => views[run.id] === undefined && void load(run.id);
  return (
    <Item
      icon={icon}
      busy={busy}
      title={
        <AppLink href={`/flows/${run.id}`} className="target" onPointerEnter={reach} onFocus={reach}>
          {run.title}
        </AppLink>
      }
    >
      <p className="text-sm">
        <strong>{word}</strong>
        {run.now.length > 0 && `: ${run.now.join(", ")}`}
        {run.failure && (run.failure.step ? ` at “${run.failure.step}”. ${run.failure.reason}` : `. ${run.failure.reason}`)}
      </p>
      <p className="text-sm text-muted-foreground">
        {run.flow}, {run.projectName}
        {run.by !== "you" && `, by ${run.by}`}, started <When at={run.createdAt} />
      </p>
    </Item>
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
