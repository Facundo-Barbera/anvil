import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient } from "@/lib/supabase/admin";
import { toThreadError } from "@/lib/threads/core";
import type { Actor, Caller, Thread } from "@/lib/threads/types";
import { buildPlan, type PlanContent, type PlanError, type PlanSection, type PlanSpec } from "./index";

export type StoredPlan = {
  thread_id: string;
  version: number;
  spec: PlanSpec;
  html: string;
  sha256: string;
  summary: string;
  sections: PlanSection[];
  created_at: string;
};

export type StoredPlanVersion = Pick<StoredPlan, "version" | "sha256" | "created_at"> & {
  created_by_kind: Actor["kind"];
  created_by: { name: string } | null;
};

export type SubmitResult =
  | { ok: true; thread: Thread; version: number; sha256: string }
  | { ok: false; errors: PlanError[] };

export async function readPlan(
  client: SupabaseClient,
  threadId: string,
  version?: number,
): Promise<StoredPlan | null> {
  let query = client
    .from("plans")
    .select("thread_id, version, spec, html, sha256, summary, sections, created_at")
    .eq("thread_id", threadId);
  if (version !== undefined) query = query.eq("version", version);

  const { data, error } = await query
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle<StoredPlan>();
  if (error) throw new Error(`The plan could not be loaded: ${error.code}`);
  return data;
}

export async function listPlanVersions(
  client: SupabaseClient,
  threadId: string,
): Promise<StoredPlanVersion[]> {
  const { data, error } = await client
    .from("plans")
    .select("version, sha256, created_at, created_by_kind, created_by:clients!created_by_id(name)")
    .eq("thread_id", threadId)
    .order("version", { ascending: false })
    .returns<StoredPlanVersion[]>();
  if (error) throw new Error(`The plan versions could not be loaded: ${error.code}`);
  return data;
}

export type Submitter = Caller | { kind: "system"; stateVersion: number };

export function checkPlan(threadId: string, content: Record<string, unknown>): PlanError[] {
  const plan = buildPlan({ ...content, identity: { thread_id: threadId, plan_version: 1 } });
  return plan.ok ? [] : plan.errors;
}

export async function submitPlan(
  thread: Pick<Thread, "id" | "latest_plan_version">,
  content: PlanContent | Record<string, unknown>,
  actor: Submitter,
  baseCommit?: string,
): Promise<SubmitResult> {
  const version = (thread.latest_plan_version ?? 0) + 1;
  const plan = buildPlan({
    ...content,
    identity: { thread_id: thread.id, plan_version: version, base_commit: baseCommit },
  });
  if (!plan.ok) return plan;

  const { data, error } = await adminClient().rpc("submit_plan", {
    p_thread_id: thread.id,
    p_version: version,
    p_spec: plan.spec,
    p_html: plan.html,
    p_sha256: plan.sha256,
    p_summary: plan.summary,
    p_sections: plan.sections,
    p_actor_kind: actor.kind,
    p_actor_id: actor.kind === "bot" ? actor.id : null,
    p_state_version: actor.kind === "system" ? actor.stateVersion : null,
  });
  if (error) throw toThreadError(error);
  return { ok: true, thread: data, version, sha256: plan.sha256 };
}
