import "server-only";
import { call } from "../database/client";
import { chooseModel, type WantedModel } from "@anvil/protocol";
import { refusalOf } from "../passing";
import { WHOLE_PLAN, type PlanComment } from "../plans/outline";
import { readPlan } from "../plans/store";
import { choiceArgs, wantsModel } from "../threads/choice";
import { choiceOfThread } from "../threads/stored-choice";
import { ThreadError } from "../threads/core";
import { threadCore } from "../threads/server";
import type { Named, ThreadState } from "../threads/types";

const decisionErrors = [
  "invalid_input",
  "not_found",
  "invalid_state",
  "stale_plan",
  "other_agent",
] as const;

export type DecisionError = (typeof decisionErrors)[number] | "unknown_section";

export type Decision = {
  actor: { kind: "owner"; id: string } | { kind: "bot"; bot: Named };
  threadId: string;
  planVersion: number;
  planSha256: string;
} & (
  // The model is for the work, instead of the one that wrote the plan. With handOver something else does the work, so the
  // thread is done, that is what it answers, and it is not followed. The answers are the ones that differ from the plan. The note says them
  // too, because it is what the thread reads.
  | { decision: "approved"; note?: string; answers?: PlanComment[]; wanted?: WantedModel; handOver?: string; follow?: boolean }
  | { decision: "changes_requested"; comments: PlanComment[] }
);

export type DecisionResult =
  | {
      ok: true;
      state: ThreadState;
      stateVersion: number;
      // Whom a bot decided for. Null when the owner decided.
      onBehalfOf: string | null;
      delegationId: string | null;
    }
  | { ok: false; code: DecisionError };

export async function decidePlan(input: Decision): Promise<DecisionResult> {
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
    const plan = await readPlan(input.threadId, input.planVersion);
    const known = [WHOLE_PLAN, ...(plan?.sections ?? []).map(({ id }) => id)];
    if (plan && sections.some(({ section_id }) => !known.includes(section_id))) {
      return { ok: false, code: "unknown_section" };
    }
  }

  const bot = input.actor.kind === "bot" ? input.actor.bot : null;
  const wanted = input.decision === "approved" ? (input.wanted ?? {}) : {};
  const choice = wantsModel(wanted) ? chooseModel(await choiceOfThread(input.threadId), wanted) : null;
  type Decided = { state: ThreadState; state_version: number; on_behalf_of: string | null; delegation_id: string | null };
  const decided = await call<Decided>("decide_plan", {
    p_client_id: bot?.id ?? null,
    p_client_name: bot?.name ?? null,
    p_thread_id: input.threadId,
    p_plan_version: input.planVersion,
    p_plan_sha256: input.planSha256,
    p_decision: input.decision,
    p_note: input.decision === "approved" ? input.note?.trim() || null : null,
    p_comments: input.decision === "changes_requested" ? input.comments : input.answers?.length ? input.answers : null,
    p_hand_over: input.decision === "approved" ? (input.handOver ?? null) : null,
    p_follow: input.decision === "approved" ? input.follow : undefined,
    ...choiceArgs(choice),
  }, "Deciding the plan").catch((error) => {
    const code = decisionErrors.find((known) => known === refusalOf(error).rule);
    if (code) return code;
    throw error;
  });
  if (typeof decided === "string") return { ok: false, code: decided };

  return {
    ok: true,
    state: decided.state,
    stateVersion: decided.state_version,
    onBehalfOf: decided.on_behalf_of,
    delegationId: decided.delegation_id,
  };
}
