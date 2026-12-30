import { attachmentPath, type Attachment, type Model } from "@anvil/protocol";
import type { StoredPlan } from "@/lib/plans/store";
import type { HistoryEntry } from "./types";

type ApprovedPlan = Pick<StoredPlan, "version" | "sha256" | "spec">;
export type Entry = Pick<HistoryEntry, "action" | "detail">;

export const attachmentsOf = ({ detail }: Pick<Entry, "detail">) => (detail.attachments ?? []) as Attachment[];

export const modelOf = (history: Entry[], first: string | null): Model =>
  (history.findLast(({ detail }) => detail.model)?.detail.model ?? first) === "opus" ? "opus" : "sonnet";

function withFiles(message: string, entry: Entry) {
  const files = attachmentsOf(entry).map((file) => `- ${attachmentPath(file)}`);
  return files.length ? `${message}\n\nAttached files:\n${files.join("\n")}` : message;
}

function instruction(entry: Entry, prompt: string): string | null {
  const { action, detail } = entry;
  switch (action) {
    case "create":
      return withFiles(prompt, entry);
    case "reply":
      return withFiles(String(detail.message), entry);
    case "approve":
      return detail.note
        ? `Your proposal was approved. Do the work now. Note: ${detail.note}`
        : "Your proposal was approved. Do the work now.";
    case "request_changes": {
      const comments = (detail.comments ?? []) as { section_id: string; text: string }[];
      const list = comments.map(({ section_id, text }) => `- ${section_id}: ${text}`).join("\n");
      return `Changes were requested to your proposal. Answer with a new version.\n${list}`;
    }
    case "requeue": {
      const { message } = (detail.failure ?? {}) as { message?: string };
      return message ? `Your machine was lost while you worked on this, and started again. Check what is already done, then continue without causing it again. What is known: ${message}` : null;
    }
    default:
      return null;
  }
}

export function pendingEntries(history: Entry[]) {
  const lastTurn = history.findLastIndex(
    ({ action, detail }, index) =>
      action === "start" &&
      !("never_ran" in detail) &&
      index < history.length - 1 &&
      history[index + 1].action !== "requeue",
  );
  const pending = history.slice(lastTurn + 1);
  const lastProposal = pending.findLastIndex(({ action }) => action === "propose");
  return pending.filter(
    ({ action }, index) =>
      index > lastProposal || (action !== "approve" && action !== "request_changes"),
  );
}

export const PLANNING =
  "Do not do the work yet. Study what is needed without changing anything, then hand in your proposal with the submit_plan tool. The work starts only after it is approved.";

const approvedText = ({ version, sha256, spec }: ApprovedPlan) =>
  `This is the approved plan, version ${version}, sha256 ${sha256}. Do what this version says:\n${JSON.stringify(spec, null, 2)}`;

export function turnPrompt(prompt: string, entries: Entry[], plan: ApprovedPlan | null) {
  return [
    ...entries.flatMap((entry) => instruction(entry, prompt) ?? []),
    ...(plan ? [approvedText(plan)] : []),
  ].join("\n\n");
}
