"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ModelChoiceError } from "@anvil/protocol";
import { z } from "zod";
import { archivePlan } from "@/lib/plans/list";
import { commentsOf, noteOf } from "@/lib/plans/review";
import { HANDED_OVER, prepareFlow, previewFlow, type FlowPreview } from "@anvil/server/plans/run";
import { readPlan } from "@anvil/server/plans/store";
import { RecipeError } from "@anvil/server/recipes/runs";
import { decidePlan, type Decision, type DecisionError } from "@anvil/server/delegation/decide";
import { wake } from "@anvil/server/later";
import { requireAccess } from "@/lib/session";
import { readPlannedThread } from "@anvil/server/plans/threads";
import { wantedModel } from "@anvil/server/threads/wanted-model";

type ReviewState = { error?: string };

// The flow as it was shown, with the models that were changed there.
const shownFlow = z.object({ name: z.string(), version: z.int(), models: z.record(z.string(), z.object(wantedModel)) });

const messages: Record<DecisionError, string> = {
  invalid_input: "Write at least one comment, or change an answer, before requesting changes.",
  not_found: "This thread no longer exists.",
  invalid_state: "This thread is no longer waiting for approval. Reload the page.",
  other_agent: "A plan keeps the agent of its thread. Choose one of its models.",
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

// The flow that approving this version as one would start. It stores and starts nothing.
export async function showFlow(threadId: string, version: number): Promise<{ flow: FlowPreview } | { error: string }> {
  const { id } = await requireAccess("passkey");
  try {
    return { flow: await previewFlow({ id }, { threadId, version }) };
  } catch (error) {
    return { error: reasonOf(error) };
  }
}

export async function review(_: ReviewState, form: FormData): Promise<ReviewState> {
  const owner = await requireAccess("passkey");

  const threadId = String(form.get("thread_id"));
  const target = {
    actor: { kind: "owner", id: owner.id },
    threadId,
    planVersion: Number(form.get("plan_version")),
    planSha256: String(form.get("plan_sha256")),
  } as const;

  const plan = (await readPlannedThread(owner.id, threadId)) && (await readPlan(threadId, target.planVersion));
  if (!plan) return { error: messages.not_found };
  const said = { comments: textsIn(form, "comments"), answers: textsIn(form, "answers"), note: String(form.get("note") ?? "").trim() };
  const note = noteOf(said, plan.sections);
  const decision = form.get("decision");
  // For the work, whether the thread does it or a flow.
  const wanted = z.object(wantedModel).parse(JSON.parse(String(form.get("model") ?? "{}")));
  let flow: Awaited<ReturnType<typeof prepareFlow>> | undefined;
  let input: Decision;
  if (decision === "flow") {
    // Before the decision, so that a plan that cannot be a flow is not approved as one.
    try {
      const shown = shownFlow.parse(JSON.parse(String(form.get("flow"))));
      flow = await prepareFlow(owner, { threadId, version: target.planVersion, note, wanted, models: shown.models });
      if (flow.name !== shown.name || flow.version !== shown.version) return { error: "The flow changed after it was shown. Go back and open it again." };
    } catch (error) {
      return { error: `The flow could not be made. ${reasonOf(error)}` };
    }
    input = { ...target, decision: "approved", note, answers: said.answers, wanted, handOver: HANDED_OVER };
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

  wake({ kind: "threads" });
  revalidatePath("/", "layout");
  if (!flow) return {};
  let run: string;
  try {
    run = await flow.start();
  } catch (error) {
    return { error: `The plan is approved, but its flow did not start. Reload the page to start it there. ${reasonOf(error)}` };
  }
  redirect(`/flows/${run}`);
}

export async function runFlow(_: ReviewState, form: FormData): Promise<ReviewState> {
  const owner = await requireAccess("passkey");
  let run: string;
  try {
    const flow = await prepareFlow(owner, { threadId: String(form.get("thread_id")), version: Number(form.get("plan_version")) });
    run = await flow.start();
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
