"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { WHOLE_PLAN } from "@/lib/contracts/pr7";
import { decidePlan, type Decision, type DecisionError } from "@/lib/delegation/decide";
import { connection } from "@/lib/router/server";
import { requireAccess } from "@/lib/session";

type ReviewState = { error?: string };

const messages: Record<DecisionError | "empty_comment", string> = {
  empty_comment: "Write what should change in every section marked as needing changes.",
  invalid_input: "Write at least one comment before requesting changes.",
  not_found: "This thread no longer exists.",
  not_delegated: "This approval is not allowed.",
  own_plan: "This approval is not allowed.",
  invalid_state: "This thread is no longer waiting for approval. Reload the page.",
  stale_plan: "The plan changed after you opened it. Reload the page and read the new version.",
  unknown_section: "A comment names a section that this version does not have. Reload the page.",
  revision_limit: "This thread has reached its limit of revisions. Approve the plan or cancel the thread.",
};

export async function review(_: ReviewState, form: FormData): Promise<ReviewState> {
  await requireAccess("passkey");

  const threadId = String(form.get("thread_id"));
  const target = {
    actor: { kind: "owner" },
    threadId,
    planVersion: Number(form.get("plan_version")),
    planSha256: String(form.get("plan_sha256")),
  } as const;

  const note = String(form.get("note") ?? "").trim();
  let input: Decision;
  if (form.get("decision") === "approved") {
    input = { ...target, decision: "approved", note };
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
    console.error("Review failed", error instanceof Error ? error.message : "unknown");
    return { error: "The decision was not saved. Try again." };
  }

  after(() => connection()?.router.dispatch());
  revalidatePath("/", "layout");
  return {};
}
