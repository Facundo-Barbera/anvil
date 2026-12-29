import type { HistoryEntry } from "./types";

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

export function turnPrompt(prompt: string, history: Entry[]) {
  const lastTurn = history.findLastIndex(
    ({ action, detail }, index) =>
      action === "start" && !("never_ran" in detail) && index < history.length - 1,
  );
  return history
    .slice(lastTurn + 1)
    .flatMap((entry) => instruction(entry, prompt) ?? [])
    .join("\n\n");
}
