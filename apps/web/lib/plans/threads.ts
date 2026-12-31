import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import { CHOICE } from "@/lib/threads/choice";
import type { Actor, Thread } from "@/lib/threads/types";
import { botLabel } from "@/lib/tokens/bot-name";
import type { PlanSpec } from "./index";
import type { PlanComment } from "./outline";

export type PlannedThread = Pick<Thread, "id" | "title" | "state" | "state_version" | "waiting_for" | "recipe_run_id" | "model" | "effort" | "fast" | "claude"> & {
  latest_plan_version: number;
  approved_plan_version: number | null;
  client: { name: string } | null;
  project: { id: string; name: string; repository: string | null; deliver_to_default: boolean } | null;
  // Null for one that a check wrote straight into the database, without what every plan has.
  plan: { type: PlanSpec["plan_type"] | null };
};

export async function readPlannedThread(ownerId: string, threadId: string): Promise<PlannedThread | null> {
  const { data, error } = await adminClient()
    .from("threads")
    .select(
      `id, title, state, state_version, waiting_for, recipe_run_id, ${CHOICE}, latest_plan_version, approved_plan_version, client:clients(name), claude, project:projects(id, name, repository, deliver_to_default), plan:plans!threads_latest_plan(type:spec->>plan_type)`,
    )
    .eq("owner_id", ownerId)
    .eq("id", threadId)
    .not("latest_plan_version", "is", null)
    .maybeSingle<PlannedThread>();
  if (error) throw new Error(`The plan could not be loaded: ${error.code}`);
  return data;
}

// What the thread answered at the end of its last turn.
export async function readResponse(threadId: string) {
  const { data, error } = await adminClient().from("threads").select("response").eq("id", threadId).single<Pick<Thread, "response">>();
  if (error) throw new Error(`The result could not be loaded: ${error.code}`);
  return data.response;
}

export type Approval = { state_version: number; note: string | null; handed_over: boolean | null; answers: PlanComment[] | null };

// The last approval: what the owner wrote with it, the answers that differ from the plan, and whether a flow does the work and not the thread.
export async function readApproval(threadId: string): Promise<Approval | null> {
  const { data, error } = await adminClient()
    .from("thread_history")
    .select("state_version, note:detail->>note, handed_over:detail->handed_over, answers:detail->comments")
    .eq("thread_id", threadId)
    .eq("action", "approve")
    .order("state_version", { ascending: false })
    .limit(1)
    .maybeSingle<Approval>();
  if (error) throw new Error(`The approval could not be loaded: ${error.code}`);
  return data;
}

type ChangeRequest = { actor_kind: Actor["kind"]; comments: PlanComment[] };

// A comment that sent a version back, whether it was written here or came over MCP.
export type Remark = PlanComment & { by: string; version: number };

export async function readRemarks({ id: threadId, client }: Pick<PlannedThread, "id" | "client">, version: number): Promise<Remark[]> {
  const { data, error } = await adminClient()
    .from("thread_history")
    .select("actor_kind, comments:detail->comments")
    .eq("thread_id", threadId)
    .eq("action", "request_changes")
    .eq("detail->>plan_version", String(version))
    .order("state_version", { ascending: false })
    .limit(1)
    .maybeSingle<ChangeRequest>();
  if (error) throw new Error(`The earlier comments could not be loaded: ${error.code}`);
  if (!data) return [];
  const by = data.actor_kind !== "bot" ? "You" : client ? botLabel(client.name) : "A bot";
  return data.comments.map((comment) => ({ ...comment, by, version }));
}
