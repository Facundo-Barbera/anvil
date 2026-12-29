"use client";

import { Button } from "@anvil/ui/button";
import { EmptyState } from "@anvil/ui/empty-state";
import { Notice } from "@anvil/ui/notice";
import { PageHeader } from "@anvil/ui/page-header";
import { RotateCcw } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { Project } from "@/lib/contracts/pr7";
import type { ActionResult } from "../action-dialog";
import { Cleanup, MachineTypes } from "./cleanup";
import { LaunchDialog } from "./launch-dialog";
import { MachineNotices } from "./machine-notices";
import { MachineTable } from "./machine-table";
import { Spend } from "./spend";
import { isOn, usd, type MachineAction, type Snapshot } from "./types";

const REFRESH_MS = 15_000;

type Props = { projects: Project[]; initial: Snapshot; loadedAt: number };

export function Machines({ projects, initial, loadedAt }: Props) {
  const [{ snapshot, at }, setLoaded] = useState({ snapshot: initial, at: loadedAt });
  const [stale, setStale] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [launched, setLaunched] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const response = await fetch("/api/machines", { cache: "no-store" }).catch(() => null);
    const next: Snapshot | null = response?.ok ? await response.json().catch(() => null) : null;
    setStale(!next);
    if (next) setLoaded({ snapshot: next, at: Date.now() });
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  async function act(action: MachineAction): Promise<ActionResult> {
    const response = await fetch("/api/machines", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(action),
    });
    const reply = await response.json().catch(() => null);
    if (!response.ok) return { error: reply?.message ?? "The action failed. Reload the page and try again." };
    if (action.action === "launch") setLaunched(reply.thread_id);
    await refresh();
    return {};
  }

  async function run(action: MachineAction) {
    const { error = null } = await act(action).catch(() => ({ error: "anvil could not be reached. Try again." }));
    setFailure(error);
  }

  const on = snapshot.machines.filter(isOn);
  const off = snapshot.machines.filter((machine) => !isOn(machine));
  const starting = on.filter(({ state }) => state === "starting").length;
  const cost = on.reduce((total, machine) => total + machine.estimated_cost_usd, 0);

  return (
    <>
      <PageHeader title="Machines and cost" status={<LaunchDialog projects={projects} onAction={act} />} />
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
      {launched && (
        <Notice kind="info" title="Machine launched">
          <Link href={`/threads/${encodeURIComponent(launched)}`}>Open its thread</Link>
        </Notice>
      )}
      <MachineNotices notices={snapshot.notices} onRun={run} />
      <section className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <h2>Running now</h2>
          <p aria-live="polite">
            {on.length - starting} running{starting > 0 && `, ${starting} starting`}, {usd(cost)} so far
          </p>
        </div>
        {on.length > 0 ? (
          <MachineTable label="Running machines" machines={on} now={at} onAction={act} onRun={run} />
        ) : (
          <EmptyState
            title="No machines running"
            description="Launch one with a task, or let a bot start a thread. A machine is cleaned up when it is idle."
          />
        )}
      </section>
      {off.length > 0 && (
        <section className="grid gap-3">
          <h2>Stopped</h2>
          <p className="text-sm text-muted-foreground">
            These machines cost only their disk. They are cleaned up by themselves once their work is saved.
          </p>
          <MachineTable label="Stopped machines" machines={off} now={at} onAction={act} onRun={run} />
        </section>
      )}
      <Spend days={snapshot.spend} now={at} />
      <div className="grid items-start gap-6 *:min-w-0 lg:grid-cols-2">
        <Cleanup />
        <MachineTypes />
      </div>
    </>
  );
}
