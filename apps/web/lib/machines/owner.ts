import "server-only";
import { after } from "next/server";
import { addressHourlyUsd, computeTypes, diskGiBMonthUsd, type RunsOn } from "@anvil/protocol";
import { connection } from "@/lib/router/server";
import type { Owner } from "@/lib/session";
import { adminClient } from "@/lib/supabase/admin";
import { ThreadError } from "@/lib/threads/core";
import { threadCore } from "@/lib/threads/server";
import type { NewThread } from "@/lib/threads/types";

const CONTROL_LEASE = 90_000;

export class OwnerError extends Error {}

export type CostRow = {
  runs_on: string;
  // Set when it is not today's price of its type. It has the public address in it.
  hourly_usd: number | null;
  // All of its life, from the function hours of the database.
  hours: { on: number; disk: number };
};

export const COST_COLUMNS = "runs_on, hourly_usd, hours";
// A month on average. The page of the machines knows the month and divides by its hours, as AWS does.
const MONTH_HOURS = 730;

function connected() {
  const current = connection();
  if (!current) throw new OwnerError("Machines are not connected yet.");
  return current;
}

function costOf({ runs_on, hourly_usd, hours }: CostRow) {
  const type = computeTypes[runs_on as RunsOn];
  return hours.on * (hourly_usd ?? type.hourlyUsd + addressHourlyUsd) + (hours.disk * type.diskGiB * diskGiBMonthUsd) / MONTH_HOURS;
}

export async function threadCosts(threadIds: string[]) {
  const { data, error } = await adminClient()
    .from("machines")
    .select(`thread_id, ${COST_COLUMNS}`)
    .in("thread_id", threadIds)
    .returns<(CostRow & { thread_id: string })[]>();
  if (error) throw new Error(`The cost could not be loaded: ${error.code}`);
  return (threadId: string) => totalCost(data.filter((row) => row.thread_id === threadId));
}

export const totalCost = (machines: CostRow[]) => machines.reduce((total, row) => total + costOf(row), 0);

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

export async function findDesktop(ownerId: string, id: string) {
  const { data, error } = await adminClient()
    .from("machines")
    .select("thread_id, thread:threads!inner(title)")
    .eq("id", id)
    .eq("thread.owner_id", ownerId)
    .eq("thread.workflow->desktop", true)
    .neq("state", "destroyed")
    .maybeSingle<{ thread_id: string; thread: { title: string } }>();
  if (error) throw new Error(`The machine could not be loaded: ${error.code}`);
  return data;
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
