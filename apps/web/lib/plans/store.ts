import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient } from "@/lib/supabase/admin";
import { chooseModel } from "@anvil/protocol";
import { choiceArgs, choiceOfProject } from "@/lib/threads/choice";
import { toThreadError } from "@/lib/threads/core";
import type { Actor, Caller, Thread, ThreadAccess } from "@/lib/threads/types";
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
  // system is the thread of the plan.
  created_by_kind: Actor["kind"];
};

export type StoredPlanVersion = Pick<StoredPlan, "version" | "sha256" | "created_at" | "created_by_kind"> & {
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
    .select("thread_id, version, spec, html, sha256, summary, sections, created_at, created_by_kind")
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

// What the thread of such a plan reads before the plan itself, once it has something to do.
const PROMPT = "Work on the plan below. It was written for you, by a person or by another agent.";

type NewPlan = {
  id: string;
  ownerId: string;
  // Null for one that the owner writes.
  clientId: string | null;
  project: { id: string; repository: string | null } | null;
  mayWrite: boolean;
  idempotencyKey?: string;
};

// A plan that no thread wrote. It waits for its decision like every other one, and no machine starts before that.
export async function createPlan({ id, ownerId, clientId, project, mayWrite, idempotencyKey }: NewPlan, content: PlanContent | Record<string, unknown>): Promise<SubmitResult> {
  const plan = buildPlan({ ...content, identity: { thread_id: id, plan_version: 1 } });
  if (!plan.ok) return plan;

  const client = adminClient();
  const access: ThreadAccess = !project?.repository ? "none" : mayWrite ? "write" : "read";
  const { data, error } = await client.rpc("create_plan", {
    p_thread_id: id,
    p_owner_id: ownerId,
    p_client_id: clientId,
    p_project_id: project?.id ?? null,
    p_repository: project?.repository ?? null,
    p_access: access,
    p_delivery: access === "write" ? {} : null,
    p_prompt: PROMPT,
    p_idempotency_key: idempotencyKey ?? null,
    p_spec: plan.spec,
    p_html: plan.html,
    p_sha256: plan.sha256,
    p_summary: plan.summary,
    p_sections: plan.sections,
    ...choiceArgs(chooseModel(await choiceOfProject(client, project?.id), {})),
  });
  if (error) throw toThreadError(error);
  // With a key that was used before, this is the plan as it is by now.
  const thread = data as Thread;
  return { ok: true, thread, version: thread.latest_plan_version!, sha256: thread.latest_plan_sha256! };
}
