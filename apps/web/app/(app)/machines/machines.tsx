"use client";

import { Button } from "@anvil/ui/button";
import { Notice } from "@anvil/ui/notice";
import { PageHeader } from "@anvil/ui/page-header";
import { RotateCcw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ActionResult } from "../action-dialog";
import { About } from "./about";
import { ByAccount } from "./by-account";
import { ByModel } from "./by-model";
import { Cost, monthSoFar } from "./cost";
import { MachineNotices } from "./machine-notices";
import { MachineTable } from "./machine-table";
import type { Filter, MachineAction, MachineView, Snapshot } from "./types";

const REFRESH_MS = 15_000;
// A change of the table waits for the next letter of a search.
const SETTLE_MS = 200;

export function Machines({ initial, first }: { initial: Snapshot; first: MachineView }) {
  const [snapshot, setSnapshot] = useState(initial);
  const [view, setView] = useState(first);
  const [stale, setStale] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const asked = useRef(0);
  const table = useRef<HTMLElement>(null);

  const refresh = useCallback(async () => {
    const turn = ++asked.current;
    const query = new URLSearchParams(Object.entries(view).map(([key, value]) => [key, String(value)]));
    const response = await fetch(`/api/machines?${query}`, { cache: "no-store" }).catch(() => null);
    const next: Snapshot | null = response?.ok ? await response.json().catch(() => null) : null;
    // Somebody changed the table meanwhile, and the answer to that is on its way.
    if (turn !== asked.current) return;
    setStale(!next);
    if (next) setSnapshot(next);
  }, [view]);

  useEffect(() => {
    const look = () => {
      if (!document.hidden) void refresh();
    };
    // The page may have been fetched ahead a while ago.
    const wait = view === first ? Math.max(0, initial.at + REFRESH_MS - Date.now()) : SETTLE_MS;
    const soon = setTimeout(look, wait);
    const timer = setInterval(look, REFRESH_MS);
    return () => {
      clearTimeout(soon);
      clearInterval(timer);
    };
  }, [refresh, view, first, initial]);

  const change = (part: Partial<MachineView>) => setView((now) => ({ ...now, ...part }));

  function show(filter: Filter) {
    change({ state: "all", account: "all", search: "", page: 0, ...filter });
    table.current?.focus({ preventScroll: true });
    table.current?.scrollIntoView({ block: "start" });
  }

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
      <p>{monthSoFar(snapshot)}</p>
      <section ref={table} tabIndex={-1} aria-label="Machines of the month" className="scroll-mt-4">
        <MachineTable snapshot={snapshot} view={view} onView={change} onAction={act} onRun={run} />
      </section>
      <ByAccount snapshot={snapshot} onShow={show} />
      <ByModel snapshot={snapshot} />
      <Cost snapshot={snapshot} onShow={show} />
      <About />
    </>
  );
}
