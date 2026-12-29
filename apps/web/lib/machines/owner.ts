import "server-only";
import { computeTypes, diskGiBHourlyUsd, type RunsOn } from "@anvil/protocol";
import { ownerEmail } from "@/lib/access";
import { connection } from "@/lib/router/server";
import { adminClient } from "@/lib/supabase/admin";
import { threadCore } from "@/lib/threads/server";
import type { NewThread, Thread } from "@/lib/threads/types";

const HOUR = 3_600_000;
const CONTROL_LEASE = 90_000;

export class OwnerError extends Error {}

type CostRow = {
  runs_on: string;
  state: "starting" | "running" | "stopping" | "stopped" | "destroyed";
  created_at: string;
  started_at: string;
  destroyed_at: string | null;
  ran_seconds: number;
};

type MachineRow = CostRow & {
  id: string;
  thread_id: string;
  stopped_at: string | null;
  seen_at: string | null;
  desktop_open: boolean;
  thread: Pick<
    Thread,
    "title" | "state" | "state_version" | "waiting_for" | "client_id" | "workflow" | "workflow_step"
  > & {
    client: { name: string } | null;
    notices: { kind: string; state_version: number }[];
  };
};

const COST_COLUMNS = "runs_on, state, created_at, started_at, destroyed_at, ran_seconds";
const COLUMNS =
  "id, thread_id, runs_on, state, created_at, started_at, destroyed_at, stopped_at, ran_seconds, seen_at, desktop_open, thread:threads(title, state, state_version, waiting_for, client_id, workflow, workflow_step, client:clients(name), notices(kind, state_version))";

type NoticeRow = {
  id: number;
  thread_id: string;
  kind: "long_task" | "start_failed" | "save_failed";
  created_at: string;
  thread: { title: string };
};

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
  return onHours * type.hourlyUsd + diskHours * type.diskGiB * diskGiBHourlyUsd;
}

const usd = (amount: number) => Math.round(amount * 10_000) / 10_000;

function spendPerDay(rows: CostRow[], now: number) {
  const days = new Map<string, number>();
  for (const row of rows) {
    const day = new Date(row.created_at).toISOString().slice(0, 10);
    days.set(day, (days.get(day) ?? 0) + costOf(row, now));
  }
  return [...days].map(([day, amount]) => ({ day, usd: usd(amount) }));
}

function present(row: MachineRow, now: number) {
  const { workflow, notices, state_version: version } = row.thread;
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
    uptime_seconds: Math.floor(upMs(row, now) / 1000),
    estimated_cost_usd: usd(costOf(row, now)),
    step: workflow && { current: row.thread.workflow_step, steps: workflow.steps },
    desktop: workflow?.desktop ? { open: row.desktop_open } : null,
    can_delete:
      row.state === "stopped" &&
      notices.some((notice) => notice.kind === "save_failed" && notice.state_version === version),
  };
}

export async function listMachines() {
  const admin = adminClient();
  const now = Date.now();
  const month = `${new Date(now).toISOString().slice(0, 7)}-01T00:00:00Z`;
  const [machines, notices, spent] = await Promise.all([
    admin
      .from("machines")
      .select(COLUMNS)
      .neq("state", "destroyed")
      .order("started_at", { ascending: false })
      .returns<MachineRow[]>(),
    admin
      .from("notices")
      .select("id, thread_id, kind, created_at, thread:threads(title)")
      .is("dismissed_at", null)
      .order("id", { ascending: false })
      .returns<NoticeRow[]>(),
    admin.from("machines").select(COST_COLUMNS).gte("created_at", month).order("created_at").returns<CostRow[]>(),
  ]);
  const error = machines.error ?? notices.error ?? spent.error;
  if (error || !machines.data || !notices.data || !spent.data) throw new Error(`Machines could not be loaded: ${error?.code}`);
  return {
    machines: machines.data.map((row) => present(row, now)),
    notices: notices.data,
    spend: spendPerDay(spent.data, now),
  };
}

export async function threadCost(threadId: string) {
  const { data, error } = await adminClient()
    .from("machines")
    .select(COST_COLUMNS)
    .eq("thread_id", threadId)
    .returns<CostRow[]>();
  if (error) throw new Error(`The cost could not be loaded: ${error.code}`);
  const now = Date.now();
  return data.reduce((total, row) => total + costOf(row, now), 0);
}

type Launch = Pick<NewThread, "prompt" | "project_id" | "access" | "ask_first" | "delivery">;

export async function launchMachine(task: Launch) {
  const { router } = connected();
  await threadCore().create({ ...task, repository: await repositoryOf(task) }, { kind: "owner" });
  await router.dispatch();
}

async function repositoryOf({ project_id: projectId, access = "none" }: Pick<Launch, "project_id" | "access">) {
  if (!projectId) {
    if (access !== "none") throw new OwnerError("Repository access needs a project.");
    return undefined;
  }
  const { data, error } = await adminClient()
    .from("projects")
    .select("repository")
    .eq("id", projectId)
    .maybeSingle<{ repository: string | null }>();
  if (error) throw new Error(`Loading the project failed: ${error.code}`);
  if (!data) throw new OwnerError("There is no such project.");
  if (access !== "none" && !data.repository) throw new OwnerError("This project has no repository.");
  return data.repository ?? undefined;
}

export async function stopMachine(threadId: string) {
  const { queue, machines } = connected();
  const thread = await queue.current(threadId);
  if (!thread) throw new OwnerError("There is no such thread.");
  await queue.fail(threadId, thread.stateVersion, {
    code: "stopped_by_owner",
    message: "You stopped the machine",
  });
  await machines.stop(threadId);
}

export async function deleteMachine(threadId: string) {
  const { machines } = connected();
  const owner = ownerEmail();
  if (!owner) throw new Error("ANVIL_OWNER_EMAIL is missing");
  const admin = adminClient();
  const { data: id, error } = await admin.rpc("request_machine_delete", { p_owner: owner, p_thread_id: threadId });
  if (error) throw new Error(`The delete was not recorded: ${error.code}`);
  if (!id) throw new OwnerError("Only a stopped machine whose saves failed 3 times can be deleted.");
  await machines.delete(threadId);
  const forgotten = await admin.rpc("forget_machine", { p_id: id });
  if (forgotten.error) console.error("The deleted machine was not recorded", forgotten.error.code);
}

export async function showDesktop(threadId: string, open: boolean) {
  const { machines } = connected();
  const { data: thread, error } = await adminClient()
    .from("threads")
    .select("workflow")
    .eq("id", threadId)
    .maybeSingle<Pick<Thread, "workflow">>();
  if (error) throw new Error(`Loading the thread failed: ${error.code}`);
  if (!thread?.workflow?.desktop) throw new OwnerError("This project does not declare a desktop.");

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

export async function watchDesktop(threadId: string, control?: "take" | "keep" | "release") {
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

export async function dismissNotice(id: number) {
  const { error } = await adminClient()
    .from("notices")
    .update({ dismissed_at: new Date().toISOString() })
    .eq("id", id)
    .is("dismissed_at", null);
  if (error) throw new Error(`The notice was not dismissed: ${error.code}`);
}
