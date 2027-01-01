import "server-only";
import { after } from "next/server";
import { chooseClaudeAccount } from "@/lib/claude/accounts";
import { connection } from "@/lib/router/server";
import type { Owner } from "@/lib/session";
import { adminClient } from "@/lib/supabase/admin";
import { ThreadError } from "@/lib/threads/core";
import { threadCore } from "@/lib/threads/server";
import type { NewThread } from "@/lib/threads/types";

const CONTROL_LEASE = 90_000;

export class OwnerError extends Error {}

function connected() {
  const current = connection();
  if (!current) throw new OwnerError("Machines are not connected yet.");
  return current;
}

type Launch = Pick<NewThread, "prompt" | "project_id" | "ask_first" | "model" | "effort" | "fast" | "agent" | "agent_model" | "claude_account_id" | "attachments" | "idempotency_key">;

export async function launchThread(ownerId: string, task: Launch) {
  const { router } = connected();
  const repository = task.project_id ? ((await projectOf(ownerId, task.project_id)).repository ?? undefined) : undefined;
  await threadCore().create(
    { ...task, repository, ...(repository ? { access: "write", delivery: {} } : {}) },
    { kind: "owner", id: ownerId },
  );
  after(() => router.dispatch());
}

export async function continueThread(
  ownerId: string,
  threadId: string,
  { prompt: message, ...rest }: Omit<Launch, "project_id" | "ask_first" | "agent" | "claude_account_id">,
) {
  const { router } = connected();
  await threadCore().send(threadId, { message, ...rest }, { kind: "owner", id: ownerId });
  after(() => router.dispatch());
}

// A thread that waits because its account is out of limit starts at once with another one.
export async function changeAccount(ownerId: string, threadId: string, accountId: string) {
  const { router } = connected();
  const { agent } = await ownThread(ownerId, threadId);
  await chooseClaudeAccount(ownerId, { thread: threadId }, accountId, agent);
  after(() => router.dispatch());
}

export async function projectOf(ownerId: string, projectId: string) {
  const { data, error } = await adminClient()
    .from("projects")
    .select("id, repository")
    .eq("id", projectId)
    .eq("owner_id", ownerId)
    .is("access_lost_at", null)
    .maybeSingle<{ id: string; repository: string | null }>();
  if (error) throw new Error(`Loading the project failed: ${error.code}`);
  if (!data) throw new OwnerError("There is no such project.");
  return data;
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
    .is("thread.hidden", false)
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
