import "server-only";
import { chooseModel, type WantedModel } from "@anvil/protocol";
import { ownerEmail } from "@/lib/access";
import type { Owner } from "@/lib/session";
import { WHOLE_PLAN, type PlanComment } from "@/lib/plans/outline";
import { readPlan } from "@/lib/plans/store";
import { adminClient } from "@/lib/supabase/admin";
import { choiceArgs, choiceOfThread, wantsModel } from "@/lib/threads/choice";
import { ThreadError } from "@/lib/threads/core";
import { threadCore } from "@/lib/threads/server";
import type { ThreadState } from "@/lib/threads/types";
import type { Named } from "./sources";

const decisionErrors = [
  "invalid_input",
  "not_found",
  "not_delegated",
  "own_plan",
  "invalid_state",
  "stale_plan",
] as const;

export type DecisionError = (typeof decisionErrors)[number] | "unknown_section";

export type Decision = {
  actor: ({ kind: "owner" } & Owner) | { kind: "bot"; bot: Named };
  threadId: string;
  planVersion: number;
  planSha256: string;
} & (
  // The model is for the work, instead of the one that wrote the plan. With handOver something else does the work, so the
  // thread is done, and that is what it answers. The answers are the ones that differ from the plan. The note says them
  // too, because it is what the thread reads.
  | { decision: "approved"; note?: string; answers?: PlanComment[]; wanted?: WantedModel; handOver?: string }
  | { decision: "changes_requested"; comments: PlanComment[] }
);

export type DecisionResult =
  | {
      ok: true;
      state: ThreadState;
      stateVersion: number;
      decidedBy: string;
      onBehalfOf: string | null;
      delegationId: string | null;
    }
  | { ok: false; code: DecisionError };

export async function decidePlan(input: Decision): Promise<DecisionResult> {
  const owner = input.actor.kind === "owner" ? input.actor.email : ownerEmail();
  if (!owner) throw new Error("ANVIL_OWNER_EMAIL is missing");

  const validPlan =
    Number.isInteger(input.planVersion) &&
    input.planVersion > 0 &&
    /^[0-9a-f]{64}$/.test(input.planSha256);
  const validComments =
    input.decision === "approved" ||
    (input.comments.length > 0 && input.comments.every(({ text }) => text.trim()));
  if (!validPlan || !validComments) return { ok: false, code: "invalid_input" };

  if (input.actor.kind === "owner") {
    try {
      await threadCore().get(input.threadId, { kind: "owner", id: input.actor.id });
    } catch (error) {
      if (error instanceof ThreadError && error.code === "not_found") return { ok: false, code: "not_found" };
      throw error;
    }
  }

  const sections = input.decision === "changes_requested" ? input.comments : (input.answers ?? []);
  if (sections.length) {
    const plan = await readPlan(adminClient(), input.threadId, input.planVersion);
    const known = [WHOLE_PLAN, ...(plan?.sections ?? []).map(({ id }) => id)];
    if (plan && sections.some(({ section_id }) => !known.includes(section_id))) {
      return { ok: false, code: "unknown_section" };
    }
  }

  const bot = input.actor.kind === "bot" ? input.actor.bot : null;
  const wanted = input.decision === "approved" ? (input.wanted ?? {}) : {};
  const choice = wantsModel(wanted) ? chooseModel(await choiceOfThread(adminClient(), input.threadId), wanted) : null;
  const { data, error } = await adminClient().rpc("decide_plan", {
    p_owner: owner,
    p_client_id: bot?.id ?? null,
    p_client_name: bot?.name ?? null,
    p_thread_id: input.threadId,
    p_plan_version: input.planVersion,
    p_plan_sha256: input.planSha256,
    p_decision: input.decision,
    p_note: input.decision === "approved" ? input.note?.trim() || null : null,
    p_comments: input.decision === "changes_requested" ? input.comments : input.answers?.length ? input.answers : null,
    p_hand_over: input.decision === "approved" ? (input.handOver ?? null) : null,
    ...choiceArgs(choice),
  });

  if (error) {
    const code = decisionErrors.find((known) => known === error.message);
    if (code) return { ok: false, code };
    throw new Error(`Plan decision failed: ${error.code}`);
  }

  return {
    ok: true,
    state: data.state,
    stateVersion: data.state_version,
    decidedBy: bot?.name ?? owner,
    onBehalfOf: bot ? owner : null,
    delegationId: data.delegation_id,
  };
}
