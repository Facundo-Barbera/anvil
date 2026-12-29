"use client";

import { Button } from "@anvil/ui/button";
import { DataTable } from "@anvil/ui/data-table";
import { EmptyState } from "@anvil/ui/empty-state";
import { Input } from "@anvil/ui/field";
import { ToggleGroup, ToggleGroupItem } from "@anvil/ui/toggle-group";
import { X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { ThreadSummary } from "@/lib/contracts/pr7";
import type { ThreadState } from "@/lib/threads/types";
import { duration, totalMs } from "./format";
import { StateLabel } from "./state-label";
import { When } from "./when";

const groups: Record<string, ThreadState[]> = {
  All: ["queued", "running", "waiting", "done", "failed", "canceled"],
  Waiting: ["waiting"],
  Running: ["running"],
  Starting: ["queued"],
  Finished: ["done", "failed", "canceled"],
};

export function ThreadTable({ threads }: { threads: ThreadSummary[] }) {
  const [group, setGroup] = useState("All");
  const [search, setSearch] = useState("");
  const words = search.trim().toLowerCase();
  const rows = threads.filter(
    ({ state, title, projectName, createdByName }) =>
      groups[group].includes(state) && `${title} ${projectName ?? ""} ${createdByName}`.toLowerCase().includes(words),
  );

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ToggleGroup
          type="single"
          aria-label="Filter by state"
          value={group}
          onValueChange={(value) => value && setGroup(value)}
        >
          {Object.entries(groups).map(([name, states]) => (
            <ToggleGroupItem key={name} value={name}>
              {name} {threads.filter(({ state }) => states.includes(state)).length}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <Input
          type="search"
          aria-label="Search threads"
          placeholder="Search threads"
          className="md:w-60"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      {rows.length ? (
        <DataTable
          stacked
          label="All threads"
          rows={rows}
          rowKey={({ id }) => id}
          columns={[
            { header: "State", onSmall: "plain", cell: (thread) => <StateLabel thread={thread} /> },
            {
              header: "Thread",
              onSmall: "title",
              cell: ({ id, title, projectName, createdByName }) => (
                <>
                  <Link href={`/threads/${id}`}>{title}</Link>
                  <p className="text-sm text-muted-foreground">
                    {projectName ?? "No project"}, created by {createdByName}
                  </p>
                </>
              ),
            },
            {
              header: "Plan",
              onSmall: "hidden",
              cell: ({ latestPlan, planApproved }) =>
                latestPlan ? `Version ${latestPlan}${planApproved ? ", approved" : ""}` : "No plan",
            },
            { header: "Updated", onSmall: "inline", cell: ({ updatedAt }) => <When at={updatedAt} /> },
            {
              header: "Time",
              onSmall: "hidden",
              numeric: true,
              cell: ({ turns }) => (turns.length ? duration(totalMs(turns)) : "Not started"),
            },
          ]}
        />
      ) : (
        <EmptyState title="No thread matches" description="Try another word, or show all threads.">
          <Button
            onClick={() => {
              setGroup("All");
              setSearch("");
            }}
          >
            <X aria-hidden />
            Show all threads
          </Button>
        </EmptyState>
      )}
    </>
  );
}
