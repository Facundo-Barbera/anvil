"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { ModelChoiceError } from "@anvil/protocol";
import { z } from "zod";
import { archivePlan } from "@/lib/plans/list";
import { commentsOf, noteOf } from "@/lib/plans/review";
import { prepareFlow } from "@/lib/plans/run";
import { readPlan } from "@/lib/plans/store";
import { RecipeError } from "@/lib/recipes/runs";
import { decidePlan, type Decision, type DecisionError } from "@/lib/delegation/decide";
import { connection } from "@/lib/router/server";
import { requireAccess } from "@/lib/session";
import { serverClient } from "@/lib/supabase/server";
import { wantedModel } from "@/lib/threads/requests";

type ReviewState = { error?: string };

const messages: Record<DecisionError, string> = {
  invalid_input: "Write at least one comment, or change an answer, before requesting changes.",
  not_found: "This thread no longer exists.",
  not_delegated: "This approval is not allowed.",
  own_plan: "This approval is not allowed.",
  invalid_state: "This thread is no longer waiting for approval. Reload the page.",
  stale_plan: "The plan changed after you opened it. Reload the page and read the new version.",
  unknown_section: "A comment names a section that this version does not have. Reload the page.",
};

const reasonOf = (error: unknown) => {
  if (error instanceof RecipeError || error instanceof ModelChoiceError) return error.message;
  console.error("The flow of a plan failed", error instanceof Error ? error.message : "unknown");
  return "Try again.";
};

// What was written about sections of the plan.
const sectionTexts = z.array(z.object({ section_id: z.string(), text: z.string().trim().min(1) }));
const textsIn = (form: FormData, name: string) => sectionTexts.parse(JSON.parse(String(form.get(name) ?? "[]")));

export async function review(_: ReviewState, form: FormData): Promise<ReviewState> {
  const { id, email } = await requireAccess("passkey");

  const threadId = String(form.get("thread_id"));
  const target = {
    actor: { kind: "owner", id, email },
    threadId,
    planVersion: Number(form.get("plan_version")),
    planSha256: String(form.get("plan_sha256")),
  } as const;

  const plan = await readPlan(await serverClient(), threadId, target.planVersion);
  if (!plan) return { error: messages.not_found };
  const said = { comments: textsIn(form, "comments"), answers: textsIn(form, "answers"), note: String(form.get("note") ?? "").trim() };
  const note = noteOf(said, plan.sections);
  const decision = form.get("decision");
  // For the work, whether the thread does it or a flow.
  const wanted = z.object(wantedModel).parse(JSON.parse(String(form.get("model") ?? "{}")));
  let start: Awaited<ReturnType<typeof prepareFlow>> | undefined;
  let input: Decision;
  if (decision === "flow") {
    // Before the decision, so that a plan that cannot be a flow is not approved as one.
    try {
      start = await prepareFlow({ id, email }, { threadId, version: target.planVersion, note, wanted });
    } catch (error) {
      return { error: `The flow could not be made. ${reasonOf(error)}` };
    }
    input = { ...target, decision: "approved", note, answers: said.answers, wanted, handOver: "The plan was approved and runs as a flow, so this thread has nothing left to do. Its page in Plans has the run." };
  } else if (decision === "approved") {
    input = { ...target, decision: "approved", note, answers: said.answers, wanted };
  } else {
    input = { ...target, decision: "changes_requested", comments: commentsOf(said, plan.sections) };
  }

  try {
    const result = await decidePlan(input);
    if (!result.ok) return { error: messages[result.code] };
  } catch (error) {
    if (error instanceof ModelChoiceError) return { error: error.message };
    console.error("Review failed", error instanceof Error ? error.message : "unknown");
    return { error: "The decision was not saved. Try again." };
  }

  after(() => connection()?.router.dispatch());
  revalidatePath("/", "layout");
  if (!start) return {};
  let run: string;
  try {
    run = await start();
  } catch (error) {
    return { error: `The plan is approved, but its flow did not start. Reload the page to start it there. ${reasonOf(error)}` };
  }
  redirect(`/flows/${run}`);
}

export async function runFlow(_: ReviewState, form: FormData): Promise<ReviewState> {
  const { id, email } = await requireAccess("passkey");
  let run: string;
  try {
    const start = await prepareFlow({ id, email }, { threadId: String(form.get("thread_id")), version: Number(form.get("plan_version")) });
    run = await start();
  } catch (error) {
    return { error: reasonOf(error) };
  }
  revalidatePath("/plans", "layout");
  redirect(`/flows/${run}`);
}

export async function archive(threadId: string, archived: boolean): Promise<ReviewState> {
  const { id } = await requireAccess("passkey");
  const answer = await archivePlan(id, String(threadId), archived === true);
  // Also after a refusal, because the list that offered it is old then.
  revalidatePath("/plans");
  return answer;
}
