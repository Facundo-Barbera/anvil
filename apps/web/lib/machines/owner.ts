import "server-only";
import { after } from "next/server";
import { computeTypes, diskGiBHourlyUsd, type RunsOn, type Vitals } from "@anvil/protocol";
import { connection } from "@/lib/router/server";
import { LOSS_COLUMNS, type Loss } from "./losses";
import type { Owner } from "@/lib/session";
import { adminClient } from "@/lib/supabase/admin";
import { ThreadError } from "@/lib/threads/core";
import { threadCore } from "@/lib/threads/server";
import type { NewThread, Thread } from "@/lib/threads/types";

const HOUR = 3_600_000;
const CONTROL_LEASE = 90_000;

export class OwnerError extends Error {}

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

type Notice = {
  id: number;
  kind: "long_task" | "start_failed" | "save_failed";
  state_version: number;
  created_at: string;
};

type MachineRow = CostRow & {
  id: string;
  thread_id: string;
  stopped_at: string | null;
  seen_at: string | null;
  desktop_open: boolean;
  vitals: Partial<Vitals> | null;
  vitals_at: string | null;
  lost_machines: Loss[];
  thread: Pick<
    Thread,
    "title" | "state" | "state_version" | "waiting_for" | "client_id" | "workflow" | "workflow_step"
  > & {
    client: { name: string } | null;
    notices: Notice[];
  };
};

export const COST_COLUMNS = "runs_on, state, created_at, started_at, destroyed_at, ran_seconds, hourly_usd";
const COLUMNS =
  `id, thread_id, runs_on, state, created_at, started_at, destroyed_at, stopped_at, ran_seconds, hourly_usd, seen_at, desktop_open, vitals, vitals_at, lost_machines(${LOSS_COLUMNS}), thread:threads!inner(title, state, state_version, waiting_for, client_id, workflow, workflow_step, client:clients(name), notices(id, kind, state_version, created_at))`;

function connected() {
  const current = connection();
  if (!current) throw new OwnerError("Machines are not connected yet.");
  return current;
}

function upMs({ state, started_at }: CostRow, now: number) {
  return state === "starting" || state === "running" ? Math.max(0, now - Date.parse(started_at)) : 0;
}

function costOf(row: CostRow, now: number) {
  const type = computeTypes[row.runs_on as RunsOn];
  const onHours = (row.ran_seconds * 1000 + upMs(row, now)) / HOUR;
  const end = row.destroyed_at ? Date.parse(row.destroyed_at) : now;
  const diskHours = Math.max(0, end - Date.parse(row.created_at)) / HOUR;
  return onHours * (row.hourly_usd ?? type.hourlyUsd) + diskHours * type.diskGiB * diskGiBHourlyUsd;
}

const usd = (amount: number) => Math.round(amount * 10_000) / 10_000;

const currentNotices = ({ thread }: MachineRow) =>
  thread.notices.filter(({ state_version }) => state_version === thread.state_version);

function present(row: MachineRow, now: number) {
  const { workflow } = row.thread;
  return {
    id: row.id,
    thread_id: row.thread_id,
    title: row.thread.title,
    thread_state: row.thread.state,
    waiting_for: row.thread.waiting_for,
    asked_by: row.thread.client_id === null ? "you" : (row.thread.client?.name ?? "an unknown bot"),
    runs_on: row.runs_on,
    state: row.state,
    started_at: row.started_at,
    stopped_at: row.stopped_at,
    last_answer_at: row.seen_at,
    vitals: row.vitals,
    vitals_at: row.vitals_at,
    last_loss: row.lost_machines.toSorted((a, b) => b.lost_at.localeCompare(a.lost_at))[0] ?? null,
    uptime_seconds: Math.floor(upMs(row, now) / 1000),
    estimated_cost_usd: usd(costOf(row, now)),
    step: workflow && { current: row.thread.workflow_step, steps: workflow.steps },
    desktop: workflow?.desktop ? { open: row.desktop_open } : null,
    can_delete: row.state === "stopped" && currentNotices(row).some(({ kind }) => kind === "save_failed"),
  };
}

export async function listMachines(ownerId: string) {
  const admin = adminClient();
  const now = Date.now();
  const month = `${new Date(now).toISOString().slice(0, 7)}-01T00:00:00Z`;
  const [machines, spent] = await Promise.all([
    admin
      .from("machines")
      .select(COLUMNS)
      .eq("thread.owner_id", ownerId)
      .neq("state", "destroyed")
      .order("started_at", { ascending: false })
      .returns<MachineRow[]>(),
    admin
      .from("machines")
      .select(`${COST_COLUMNS}, thread:threads!inner()`)
      .eq("thread.owner_id", ownerId)
      .gte("created_at", month)
      .returns<CostRow[]>(),
  ]);
  const error = machines.error ?? spent.error;
  if (error || !machines.data || !spent.data) throw new Error(`Machines could not be loaded: ${error?.code}`);
  return {
    machines: machines.data.map((row) => present(row, now)),
    notices: machines.data.flatMap((row) =>
      currentNotices(row).map(({ id, kind, created_at }) => ({
        id,
        kind,
        created_at,
        thread_id: row.thread_id,
        title: row.thread.title,
      })),
    ),
    spend: usd(spent.data.reduce((total, row) => total + costOf(row, now), 0)),
  };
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

type Launch = Pick<NewThread, "prompt" | "project_id" | "model" | "attachments" | "idempotency_key">;

export async function launchThread(ownerId: string, task: Launch) {
  const { router } = connected();
  const repository = await repositoryOf(ownerId, task.project_id);
  await threadCore().create(
    { ...task, repository, ...(repository ? { access: "write", delivery: {} } : {}) },
    { kind: "owner", id: ownerId },
  );
  after(() => router.dispatch());
}

export async function continueThread(
  ownerId: string,
  threadId: string,
  { prompt: message, model, attachments, idempotency_key }: Omit<Launch, "project_id">,
) {
  const { router } = connected();
  await threadCore().send(threadId, { message, model, attachments, idempotency_key }, { kind: "owner", id: ownerId });
  after(() => router.dispatch());
}

async function repositoryOf(ownerId: string, projectId?: string) {
  if (!projectId) return undefined;
  const { data, error } = await adminClient()
    .from("projects")
    .select("repository")
    .eq("id", projectId)
    .eq("owner_id", ownerId)
    .maybeSingle<{ repository: string | null }>();
  if (error) throw new Error(`Loading the project failed: ${error.code}`);
  if (!data) throw new OwnerError("There is no such project.");
  return data.repository ?? undefined;
}

async function ownThread(ownerId: string, threadId: string) {
  try {
    return await threadCore().get(threadId, { kind: "owner", id: ownerId });
  } catch (error) {
    if (error instanceof ThreadError && error.code === "not_found") throw new OwnerError("There is no such thread.");
    throw error;
  }
}

export async function stopMachine(ownerId: string, threadId: string) {
  const { queue, machines } = connected();
  await ownThread(ownerId, threadId);
  const failure = { code: "stopped_by_owner", message: "You stopped the machine" } as const;
  // The work can start in the moment between the look and the stop. The stop is meant for that work too.
  for (;;) {
    const thread = await queue.current(threadId);
    if (!thread) throw new OwnerError("There is no such thread.");
    if (thread.state !== "queued" && thread.state !== "running") break;
    if (await queue.fail(threadId, thread.stateVersion, failure)) break;
  }
  await machines.stop(threadId);
}

export async function deleteMachine(owner: Owner, threadId: string) {
  const { machines } = connected();
  await ownThread(owner.id, threadId);
  const admin = adminClient();
  const { data: id, error } = await admin.rpc("request_machine_delete", { p_owner: owner.email, p_thread_id: threadId });
  if (error) throw new Error(`The delete was not recorded: ${error.code}`);
  if (!id) throw new OwnerError("Only a stopped machine whose saves failed 3 times can be deleted.");
  await machines.delete(threadId);
  const forgotten = await admin.rpc("forget_machine", { p_id: id });
  if (forgotten.error) console.error("The deleted machine was not recorded", forgotten.error.code);
}

export async function showDesktop(ownerId: string, threadId: string, open: boolean) {
  const { machines } = connected();
  const { workflow } = await ownThread(ownerId, threadId);
  if (!workflow?.desktop) throw new OwnerError("This project does not declare a desktop.");

  const changed = await adminClient()
    .from("machines")
    .update({
      desktop_open: open,
      desktop_seen_at: new Date().toISOString(),
      ...(open ? {} : { desktop_control_until: null }),
    })
    .eq("thread_id", threadId)
    .in("state", ["starting", "running"])
    .select("id");
  if (changed.error) throw new Error(`Changing the desktop failed: ${changed.error.code}`);
  if (!open) return null;
  if (!changed.data.length) throw new OwnerError("The machine is off. Send it a task to start it.");
  return machines.desktop(threadId);
}

export async function watchDesktop(ownerId: string, threadId: string, control?: "take" | "keep" | "release") {
  await ownThread(ownerId, threadId);
  const now = Date.now();
  const until = control === "release" ? null : new Date(now + CONTROL_LEASE).toISOString();
  const seen = adminClient()
    .from("machines")
    .update({
      desktop_seen_at: new Date(now).toISOString(),
      ...(control ? { desktop_control_until: until } : {}),
    })
    .eq("thread_id", threadId)
    .eq("desktop_open", true);
  if (control === "keep") seen.gt("desktop_control_until", new Date(now).toISOString());
  const { data, error } = await seen.select("id");
  if (error) throw new Error(`The desktop signal was not stored: ${error.code}`);
  return data.length > 0;
}
