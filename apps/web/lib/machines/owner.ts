import "server-only";
import { call, row } from "@anvil/server/database/client";
import { nothing, sql } from "@anvil/server/database/sql";
import { chooseClaudeAccount } from "@anvil/server/claude/accounts";
import { wake } from "@anvil/server/later";
import { connection } from "@anvil/server/router/server";
import type { Owner } from "@/lib/session";
import { ThreadError } from "@anvil/server/threads/core";
import { threadCore } from "@anvil/server/threads/server";
import type { NewThread } from "@anvil/server/threads/types";

const CONTROL_LEASE = 90_000;

export class OwnerError extends Error {}

function connected() {
  const current = connection();
  if (!current) throw new OwnerError("Machines are not connected yet.");
  return current;
}

type Launch = Pick<NewThread, "prompt" | "project_id" | "ask_first" | "model" | "effort" | "fast" | "claude_account_id" | "attachments" | "idempotency_key">;

export async function launchThread(ownerId: string, task: Launch) {
  connected();
  const repository = task.project_id ? ((await projectOf(ownerId, task.project_id)).repository ?? undefined) : undefined;
  await threadCore().create(
    { ...task, repository, ...(repository ? { access: "write", delivery: {} } : {}) },
    { kind: "owner", id: ownerId },
  );
  wake({ kind: "threads" });
}

export async function continueThread(
  ownerId: string,
  threadId: string,
  { prompt: message, ...rest }: Omit<Launch, "project_id" | "ask_first" | "claude_account_id">,
) {
  connected();
  await threadCore().send(threadId, { message, ...rest }, { kind: "owner", id: ownerId });
  wake({ kind: "threads" });
}

// A thread that waits because its account is out of limit starts at once with another one.
export async function changeAccount(ownerId: string, threadId: string, accountId: string) {
  connected();
  await chooseClaudeAccount(ownerId, { thread: threadId }, accountId);
  wake({ kind: "threads" });
}

export async function projectOf(ownerId: string, projectId: string) {
  const project = await row<{ id: string; repository: string | null }>("Loading the project", sql`
    select id, repository from projects where id = ${projectId} and owner_id = ${ownerId} and access_lost_at is null`);
  if (!project) throw new OwnerError("There is no such project.");
  return project;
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
  const id = await call<string | null>("request_machine_delete", { p_owner: owner.email, p_thread_id: threadId }, "Recording the delete");
  if (!id) throw new OwnerError("Only a stopped machine whose saves failed 3 times can be deleted.");
  await machines.delete(threadId);
  await call("forget_machine", { p_id: id }, "Recording the deleted machine").catch((error) => console.error(error.message));
}

export const findDesktop = (ownerId: string, id: string) =>
  row<{ thread_id: string; thread: { title: string } }>("Loading the machine", sql`
    select m.thread_id, json_build_object('title', t.title) as thread from machines m join threads t on t.id = m.thread_id
    where m.id = ${id} and t.owner_id = ${ownerId} and not hidden(t) and t.workflow->'desktop' = 'true' and m.state <> 'destroyed'`);

export async function showDesktop(ownerId: string, threadId: string, open: boolean) {
  const { machines } = connected();
  const { workflow } = await ownThread(ownerId, threadId);
  if (!workflow?.desktop) throw new OwnerError("This project does not declare a desktop.");

  const changed = await row("Changing the desktop", sql`
    update machines set desktop_open = ${open}, desktop_seen_at = now(), desktop_control_until = case when ${open} then desktop_control_until end
    where thread_id = ${threadId} and state in ('starting', 'running') returning id`);
  if (!open) return null;
  if (!changed) throw new OwnerError("The machine is off. Send it a task to start it.");
  return machines.desktop(threadId);
}

export async function watchDesktop(ownerId: string, threadId: string, control?: "take" | "keep" | "release") {
  await ownThread(ownerId, threadId);
  const until = control === "release" ? null : new Date(Date.now() + CONTROL_LEASE).toISOString();
  const seen = await row("Storing the desktop signal", sql`
    update machines set desktop_seen_at = now() ${control ? sql`, desktop_control_until = ${until}` : nothing}
    where thread_id = ${threadId} and desktop_open ${control === "keep" ? sql`and desktop_control_until > now()` : nothing} returning id`);
  return seen !== null;
}
