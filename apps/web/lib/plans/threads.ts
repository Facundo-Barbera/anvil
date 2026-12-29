import "server-only";
import type { PlanComment } from "@/lib/contracts/pr7";
import { adminClient } from "@/lib/supabase/admin";
import type { Actor, Thread } from "@/lib/threads/types";
import type { PlanSpec } from "./index";

export type PlannedThread = Pick<Thread, "id" | "title" | "state" | "waiting_for"> & {
  latest_plan_version: number;
  approved_plan_version: number | null;
  client_id: string | null;
  client: { name: string } | null;
  project: { name: string } | null;
  plan: { created_at: string; type: PlanSpec["plan_type"] };
};

export async function listPlannedThreads(): Promise<PlannedThread[]> {
  const { data, error } = await adminClient()
    .from("threads")
    .select(
      "id, title, state, waiting_for, latest_plan_version, approved_plan_version, client_id, client:clients(name), project:projects(name), plan:plans!threads_latest_plan(created_at, type:spec->>plan_type)",
    )
    .not("latest_plan_version", "is", null)
    .order("updated_at", { ascending: false })
    .returns<PlannedThread[]>();
  if (error) throw new Error(`Plans could not be loaded: ${error.code}`);
  return data;
}

export async function countWaitingPlans(): Promise<number> {
  const { count, error } = await adminClient()
    .from("threads")
    .select("id", { count: "exact", head: true })
    .eq("waiting_for", "approval");
  if (error) throw new Error(`Waiting plans could not be counted: ${error.code}`);
  return count ?? 0;
}

export type ChangeRequest = { actor_kind: Actor["kind"]; comments: PlanComment[] };

export async function readChangeRequest(threadId: string, version: number): Promise<ChangeRequest | null> {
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
  return data;
}
