"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { ModelChoiceError } from "@anvil/protocol";
import { z } from "zod";
import { archivePlan } from "@/lib/plans/list";
import { WHOLE_PLAN } from "@/lib/plans/outline";
import { HANDED_OVER, prepareFlow, previewFlow, type FlowPreview } from "@/lib/plans/run";
import { RecipeError } from "@/lib/recipes/runs";
import { decidePlan, type Decision, type DecisionError } from "@/lib/delegation/decide";
import { connection } from "@/lib/router/server";
import { requireAccess } from "@/lib/session";
import { wantedModel } from "@/lib/threads/requests";

type ReviewState = { error?: string };

// The flow as it was shown, with the models that were changed there.
const shownFlow = z.object({ name: z.string(), version: z.int(), models: z.record(z.string(), z.object(wantedModel)) });

const messages: Record<DecisionError | "empty_comment", string> = {
  empty_comment: "Write what should change in every section marked as needing changes.",
  invalid_input: "Write at least one comment before requesting changes.",
  not_found: "This thread no longer exists.",
  invalid_state: "This thread is no longer waiting for approval. Reload the page.",
  stale_plan: "The plan changed after you opened it. Reload the page and read the new version.",
  unknown_section: "A comment names a section that this version does not have. Reload the page.",
};

const reasonOf = (error: unknown) => {
  if (error instanceof RecipeError || error instanceof ModelChoiceError) return error.message;
  console.error("The flow of a plan failed", error instanceof Error ? error.message : "unknown");
  return "Try again.";
};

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
  const { id, email } = await requireAccess("passkey");

  const threadId = String(form.get("thread_id"));
  const target = {
    actor: { kind: "owner", id, email },
    threadId,
    planVersion: Number(form.get("plan_version")),
    planSha256: String(form.get("plan_sha256")),
  } as const;

  const note = String(form.get("note") ?? "").trim();
  const decision = form.get("decision");
  // For the work, whether the thread does it or a flow.
  const wanted = z.object(wantedModel).parse(JSON.parse(String(form.get("model") ?? "{}")));
  let flow: Awaited<ReturnType<typeof prepareFlow>> | undefined;
  let input: Decision;
  if (decision === "flow") {
    // Before the decision, so that a plan that cannot be a flow is not approved as one.
    try {
      const shown = shownFlow.parse(JSON.parse(String(form.get("flow"))));
      flow = await prepareFlow({ id }, { threadId, version: target.planVersion, note, wanted, models: shown.models });
      if (flow.name !== shown.name || flow.version !== shown.version) return { error: "The flow changed after it was shown. Go back and open it again." };
    } catch (error) {
      return { error: `The flow could not be made. ${reasonOf(error)}` };
    }
    input = { ...target, decision: "approved", note, wanted, handOver: HANDED_OVER };
  } else if (decision === "approved") {
    input = { ...target, decision: "approved", note, wanted };
  } else {
    const comments = [...form.entries()]
      .filter(([name]) => name.startsWith("comment:"))
      .map(([name, value]) => ({ section_id: name.slice("comment:".length), text: String(value).trim() }));
    if (comments.some(({ text }) => !text)) return { error: messages.empty_comment };
    if (note) comments.push({ section_id: WHOLE_PLAN, text: note });
    input = { ...target, decision: "changes_requested", comments };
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
  const { id } = await requireAccess("passkey");
  let run: string;
  try {
    const flow = await prepareFlow({ id }, { threadId: String(form.get("thread_id")), version: Number(form.get("plan_version")) });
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
