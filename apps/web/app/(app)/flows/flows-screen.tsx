"use client";

import { PageHeader } from "@anvil/ui/page-header";
import { ToggleGroup, ToggleGroupItem } from "@anvil/ui/toggle-group";
import { useRuns, type Tab } from "../run-store";
import { NeedsYou } from "./needs-you";
import { RunList } from "./run-list";
import { Stale } from "../stale";
import { Start } from "./start";

export function FlowsScreen() {
  const { runs, stale, owed, tab, setTab, refresh } = useRuns();
  // Until the person chooses, what matters most shows first.
  const shown = tab ?? (owed ? "needs-you" : "runs");
  const tabs: [Tab, string][] = [
    ["needs-you", owed ? `Needs you, ${owed}` : "Needs you"],
    ["runs", "Runs"],
    ["start", "Start"],
  ];
  return (
    <>
      <PageHeader
        title="Flows"
        actions={
          <ToggleGroup
            type="single"
            aria-label="Show"
            value={shown}
            // Pressing the one that shows chooses it too, so that what loads later does not take its place.
            onValueChange={(next: Tab | "") => setTab(next || shown)}
          >
            {tabs.map(([value, label]) => (
              <ToggleGroupItem key={value} value={value}>
                {label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        }
      />
      {stale.list && shown !== "start" && <Stale empty={!runs} onRetry={() => void refresh()} />}
      {shown === "start" ? (
        <Start />
      ) : !runs ? (
        !stale.list && <p role="status" className="text-sm text-muted-foreground">Loading the flows</p>
      ) : shown === "needs-you" ? (
        <NeedsYou runs={runs} />
      ) : (
        <RunList runs={runs} />
      )}
    </>
  );
}
