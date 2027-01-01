import "server-only";
import { call, row, rows } from "../database/client";
import { nothing, sql } from "../database/sql";
import { chooseModel } from "@anvil/protocol";
import { choiceArgs } from "../threads/choice";
import { choiceOfProject } from "../threads/stored-choice";
import { ruled } from "../threads/core";
import type { Actor, Caller, Thread, ThreadAccess } from "../threads/types";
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

// Who asks has looked up the thread as theirs, because a plan is as visible as its thread.
export const readPlan = (threadId: string, version?: number) =>
  row<StoredPlan>("Loading the plan", sql`
    select thread_id, version, spec, html, sha256, summary, sections, created_at, created_by_kind from plans
    where thread_id = ${threadId} ${version === undefined ? nothing : sql`and version = ${version}`} order by version desc limit 1`);

export const listPlanVersions = (threadId: string) =>
  rows<StoredPlanVersion>("Loading the plan versions", sql`
    select p.version, p.sha256, p.created_at, p.created_by_kind, case when c.id is not null then json_build_object('name', c.name) end as created_by
    from plans p left join clients c on c.id = p.created_by_id where p.thread_id = ${threadId} order by p.version desc`);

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

  const submitted = await ruled(call<Thread>("submit_plan", {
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
  }));
  return { ok: true, thread: submitted, version, sha256: plan.sha256 };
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

  const access: ThreadAccess = !project?.repository ? "none" : mayWrite ? "write" : "read";
  // With a key that was used before, this is the plan as it is by now.
  const thread = await ruled(call<Thread>("create_plan", {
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
    ...choiceArgs(chooseModel(await choiceOfProject(project?.id), {})),
  }));
  return { ok: true, thread, version: thread.latest_plan_version!, sha256: thread.latest_plan_sha256! };
}
