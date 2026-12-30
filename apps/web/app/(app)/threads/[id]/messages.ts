import type { ThreadPart } from "@anvil/protocol";
import type { UIMessage } from "ai/ui";
import type { ThreadDetail } from "@/lib/delegation/sources";
import { attachmentsOf } from "@/lib/threads/prompt";
import type { listParts } from "@/lib/threads/parts";
import type { ArtifactStore } from "@/lib/artifacts";

export type ThreadMessage = UIMessage<{ author?: string; at?: string; ms?: number } | undefined>;

export const turnMessage = (version: number, parts: ThreadPart[], ms?: number): ThreadMessage => ({
  id: String(version),
  role: "assistant",
  metadata: { ms },
  parts: parts as ThreadMessage["parts"],
});

function said({ action, detail }: ThreadDetail["history"][number], prompt: string) {
  if (action === "create") return prompt;
  if (action === "reply") return String(detail.message);
  if (action === "approve") return [`Approved plan version ${detail.plan_version}.`, detail.note].filter(Boolean).join("\n\n");
  if (action !== "request_changes") return null;
  const comments = (detail.comments ?? []) as { text: string }[];
  return [`Asked for changes to plan version ${detail.plan_version}.`, ...comments.map(({ text }) => text)].join("\n\n");
}

export async function messagesOf(
  { id, history, prompt, turns }: ThreadDetail,
  rows: Awaited<ReturnType<typeof listParts>>,
  store?: ArtifactStore,
): Promise<ThreadMessage[]> {
  const turnOf = (version: number) => rows.filter((row) => row.state_version === version).map(({ part }) => part);

  const messages = history.map(async (entry): Promise<ThreadMessage | null> => {
    const { action, detail, by, state_version: version } = entry;
    if (action === "start") {
      const parts = turnOf(version);
      const turn = turns.find((item) => item.version === version);
      return parts.length ? turnMessage(version, parts, turn?.live ? undefined : turn?.ms) : null;
    }
    if (action === "finish") {
      const response = String(detail.response);
      const last = turnOf(version - 1).findLast((part) => part.type === "text");
      return last?.text.trim() === response.trim() ? null : turnMessage(version, [{ type: "text", text: response }]);
    }
    if (action === "propose") {
      const plan = Number(detail.plan_version);
      return turnMessage(version, [{ type: "text", text: `Plan version ${plan} is ready. [Read the plan](/plans/${id}?version=${plan})` }]);
    }
    const text = said(entry, prompt);
    if (!text) return null;
    const files = store ? attachmentsOf(entry) : [];
    return {
      id: String(version),
      role: "user",
      metadata: { author: by && by !== "You" ? `${by}, ` : undefined, at: entry.created_at },
      parts: [
        { type: "text", text },
        ...(await Promise.all(
          files.map(async (file) => ({
            type: "file" as const,
            filename: file.name,
            mediaType: file.type,
            url: await store!.attachmentUrl(file),
          })),
        )),
      ],
    };
  });
  return (await Promise.all(messages)).filter((message) => message !== null);
}
