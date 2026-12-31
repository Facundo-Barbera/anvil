import "server-only";
import { computeTypes, diskGiBHourlyUsd, type RunsOn } from "@anvil/protocol";
import { adminClient } from "@/lib/supabase/admin";

const HOUR = 3_600_000;

export type CostRow = {
  runs_on: string;
  state: "starting" | "running" | "stopping" | "stopped" | "destroyed";
  created_at: string;
  started_at: string;
  destroyed_at: string | null;
  ran_seconds: number;
  // Set when it is not today's price of its type.
  hourly_usd: number | null;
};

export const COST_COLUMNS = "runs_on, state, created_at, started_at, destroyed_at, ran_seconds, hourly_usd";

export function upMs({ state, started_at }: CostRow, now: number) {
  return state === "starting" || state === "running" ? Math.max(0, now - Date.parse(started_at)) : 0;
}

export function costOf(row: CostRow, now: number) {
  const type = computeTypes[row.runs_on as RunsOn];
  const onHours = (row.ran_seconds * 1000 + upMs(row, now)) / HOUR;
  const end = row.destroyed_at ? Date.parse(row.destroyed_at) : now;
  const diskHours = Math.max(0, end - Date.parse(row.created_at)) / HOUR;
  return onHours * (row.hourly_usd ?? type.hourlyUsd) + diskHours * type.diskGiB * diskGiBHourlyUsd;
}

export async function threadCosts(threadIds: string[]) {
  const { data, error } = await adminClient()
    .from("machines")
    .select(`thread_id, ${COST_COLUMNS}`)
    .in("thread_id", threadIds)
    .returns<(CostRow & { thread_id: string })[]>();
  if (error) throw new Error(`The cost could not be loaded: ${error.code}`);
  const now = Date.now();
  return (threadId: string) => data.reduce((total, row) => total + (row.thread_id === threadId ? costOf(row, now) : 0), 0);
}

export const totalCost = (machines: CostRow[], now = Date.now()) => machines.reduce((total, row) => total + costOf(row, now), 0);
