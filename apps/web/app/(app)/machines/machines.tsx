"use client";

import { Button } from "@anvil/ui/button";
import { EmptyState } from "@anvil/ui/empty-state";
import { Notice } from "@anvil/ui/notice";
import { PageHeader } from "@anvil/ui/page-header";
import { RotateCcw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { ActionResult } from "../action-dialog";
import { usd } from "../threads/format";
import { About } from "./about";
import { MachineNotices } from "./machine-notices";
import { MachineTable } from "./machine-table";
import { isOn, type MachineAction, type Snapshot } from "./types";

const REFRESH_MS = 15_000;

function monthSoFar(total: number, now: number) {
  const today = new Date(now);
  const days = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 0)).getUTCDate();
  const month = today.toLocaleDateString("en-GB", { month: "long", timeZone: "UTC" });
  return `${month} so far: ${usd(total)}. Expected by month end: ${usd((total / today.getUTCDate()) * days)}.`;
}

type Props = { initial: Snapshot; loadedAt: number };

export function Machines({ initial, loadedAt }: Props) {
  const [{ snapshot, at }, setLoaded] = useState({ snapshot: initial, at: loadedAt });
  const [stale, setStale] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const response = await fetch("/api/machines", { cache: "no-store" }).catch(() => null);
    const next: Snapshot | null = response?.ok ? await response.json().catch(() => null) : null;
    setStale(!next);
    if (next) setLoaded({ snapshot: next, at: Date.now() });
  }, []);

  useEffect(() => {
    const look = () => {
      if (!document.hidden) void refresh();
    };
    // The page may have been fetched ahead a while ago.
    const first = setTimeout(look, Math.max(0, loadedAt + REFRESH_MS - Date.now()));
    const timer = setInterval(look, REFRESH_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [refresh, loadedAt]);

  async function act(action: MachineAction): Promise<ActionResult> {
    const response = await fetch("/api/machines", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(action),
    });
    const reply = await response.json().catch(() => null);
    if (!response.ok) return { error: reply?.message ?? "The action failed. Reload the page and try again." };
    await refresh();
    return {};
  }

  async function run(action: MachineAction) {
    const { error = null } = await act(action).catch(() => ({ error: "anvil could not be reached. Try again." }));
    setFailure(error);
  }

  const on = snapshot.machines.filter(isOn);
  const off = snapshot.machines.filter((machine) => !isOn(machine));

  return (
    <>
      <PageHeader title="Machines" />
      {stale && (
        <Notice kind="error" title="The machines could not be loaded again">
          <p>What you see is from the last time it worked.</p>
          <Button onClick={refresh}>
            <RotateCcw aria-hidden />
            Try again
          </Button>
        </Notice>
      )}
      {failure && <Notice kind="error" title={failure} />}
      <MachineNotices notices={snapshot.notices} />
      <section className="grid gap-3">
        <h2>Running now</h2>
        {on.length > 0 ? (
          <MachineTable label="Running machines" machines={on} now={at} onAction={act} onRun={run} />
        ) : (
          <EmptyState title="No machines running" description="Every thread gets its own machine when it starts." />
        )}
      </section>
      {off.length > 0 && (
        <section className="grid gap-3">
          <h2>Stopped</h2>
          <p className="text-sm text-muted-foreground">Only their disk costs money until they are removed.</p>
          <MachineTable label="Stopped machines" machines={off} now={at} onAction={act} onRun={run} />
        </section>
      )}
      <p className="text-sm text-muted-foreground">{monthSoFar(snapshot.spend, at)}</p>
      <About />
    </>
  );
}
