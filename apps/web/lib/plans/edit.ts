import "server-only";
import { projectOf } from "@/lib/machines/owner";
import type { Owner } from "@/lib/session";
import { adminClient } from "@anvil/server/supabase/admin";
import { ThreadError } from "@anvil/server/threads/core";
import { threadCore } from "@anvil/server/threads/server";
import { comparePlans, type ComparedSection } from "./compare";
import { withDiagram } from "@anvil/server/plans/drawn";
import { buildPlan, planDraft, type PlanContent, type PlanError } from "@anvil/server/plans/index";
import { createPlan, readPlan, submitPlan } from "@anvil/server/plans/store";

type Written = { ok: true; content: PlanContent } | { ok: false; errors: PlanError[] };

// What the editor has, which can lack anything at any moment.
function written(plan: unknown): Written {
  const draft = planDraft.safeParse(plan);
  if (draft.success) return { ok: true, content: withDiagram(draft.data) };
  return { ok: false, errors: draft.error.issues.map(({ path, message }) => ({ path: path.join("."), message })) };
}

export type Preview = { errors: PlanError[] } | { sections: ComparedSection[] };

export function previewPlan(plan: unknown): Preview {
  const draft = written(plan);
  if (!draft.ok) return { errors: draft.errors };
  const built = buildPlan({ ...draft.content, identity: { thread_id: "preview", plan_version: 1 } });
  return built.ok ? { sections: comparePlans(built.spec) } : { errors: built.errors };
}

type Saving = {
  id: string;
  // The version it was made from, or null for a new plan.
  base: number | null;
  projectId: string | null;
  plan: unknown;
};

// `newer` is a version that was saved after the owner began.
export type Saved = { version: number } | { errors: PlanError[] } | { newer: number };

export async function savePlan(owner: Owner, { id, base, projectId, plan }: Saving): Promise<Saved> {
  const draft = written(plan);
  if (!draft.ok) return { errors: draft.errors };
  try {
    if (base === null) {
      const project = projectId ? await projectOf(owner.id, projectId) : null;
      const made = await createPlan({ id, ownerId: owner.id, clientId: null, project, mayWrite: true, idempotencyKey: id }, draft.content);
      return made.ok ? { version: 1 } : { errors: made.errors };
    }
    await threadCore().get(id, { kind: "owner", id: owner.id });
    const before = await readPlan(adminClient(), id, base);
    const saved = await submitPlan({ id, latest_plan_version: base }, draft.content, { kind: "owner", id: owner.id }, before?.spec.identity.base_commit);
    return saved.ok ? { version: saved.version } : { errors: saved.errors };
  } catch (error) {
    if (!(error instanceof ThreadError) || (error.code !== "version_conflict" && error.code !== "idempotency_conflict")) throw error;
    const latest = await readPlan(adminClient(), id);
    if (!latest) throw error;
    // The same request can arrive twice, and then the first one already saved it. The same words give the same file.
    const again = buildPlan({ ...draft.content, identity: latest.spec.identity });
    const mine = latest.created_by_kind === "owner" && latest.version === (base ?? 0) + 1 && again.ok && again.sha256 === latest.sha256;
    return mine ? { version: latest.version } : { newer: latest.version };
  }
}
