import type { StoredPlan } from "@/lib/plans/store";
import type { HistoryEntry } from "./types";

type ApprovedPlan = Pick<StoredPlan, "version" | "sha256" | "spec">;
type Entry = Pick<HistoryEntry, "action" | "detail">;

function instruction({ action, detail }: Entry, prompt: string): string | null {
  switch (action) {
    case "create":
      return prompt;
    case "reply":
      return String(detail.message);
    case "approve":
      return detail.note
        ? `Your proposal was approved. Do the work now. Note: ${detail.note}`
        : "Your proposal was approved. Do the work now.";
    case "request_changes": {
      const comments = (detail.comments ?? []) as { section_id: string; text: string }[];
      const list = comments.map(({ section_id, text }) => `- ${section_id}: ${text}`).join("\n");
      return `Changes were requested to your proposal. Answer with a new version.\n${list}`;
    }
    default:
      return null;
  }
}

export function pendingEntries(history: Entry[]) {
  const lastTurn = history.findLastIndex(
    ({ action, detail }, index) =>
      action === "start" && !("never_ran" in detail) && index < history.length - 1,
  );
  const pending = history.slice(lastTurn + 1);
  const lastProposal = pending.findLastIndex(({ action }) => action === "propose");
  return pending.filter(
    ({ action }, index) =>
      index > lastProposal || (action !== "approve" && action !== "request_changes"),
  );
}

const PLANNING =
  "Do not do the work yet. Study what is needed without changing anything, then hand in your proposal with the submit_plan tool. The work starts only after it is approved.";

const approvedText = ({ version, sha256, spec }: ApprovedPlan) =>
  `This is the approved plan, version ${version}, sha256 ${sha256}. Do what this version says:\n${JSON.stringify(spec, null, 2)}`;

export function turnPrompt(
  prompt: string,
  entries: Entry[],
  { plan, planning }: { plan: ApprovedPlan | null; planning: boolean },
) {
  return [
    ...entries.flatMap((entry) => instruction(entry, prompt) ?? []),
    ...(plan ? [approvedText(plan)] : []),
    ...(planning ? [PLANNING] : []),
  ].join("\n\n");
}
