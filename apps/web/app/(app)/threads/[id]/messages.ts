import type { ThreadPart } from "@anvil/protocol";
import type { UIMessage } from "ai/ui";
import type { ThreadDetail } from "@/lib/delegation/sources";
import { attachmentsOf } from "@/lib/threads/prompt";
import type { listParts } from "@/lib/threads/parts";
import type { ArtifactStore } from "@/lib/artifacts";

export type ThreadMessage = UIMessage<{ author?: string } | undefined>;

export const turnMessage = (version: number, parts: ThreadPart[]): ThreadMessage => ({
  id: String(version),
  role: "assistant",
  parts: parts as ThreadMessage["parts"],
});

export async function messagesOf(
  { history, prompt }: ThreadDetail,
  rows: Awaited<ReturnType<typeof listParts>>,
  store?: ArtifactStore,
): Promise<ThreadMessage[]> {
  const turnOf = (version: number) => rows.filter((row) => row.state_version === version).map(({ part }) => part);

  const messages = history.map(async (entry): Promise<ThreadMessage | null> => {
    const { action, detail, by, state_version: version } = entry;
    if (action === "start") {
      const parts = turnOf(version);
      return parts.length ? turnMessage(version, parts) : null;
    }
    if (action === "finish") {
      const response = String(detail.response);
      const said = turnOf(version - 1).findLast((part) => part.type === "text");
      return said?.text.trim() === response.trim() ? null : turnMessage(version, [{ type: "text", text: response }]);
    }
    if (action !== "create" && action !== "reply") return null;
    const files = store ? attachmentsOf(entry) : [];
    return {
      id: String(version),
      role: "user",
      metadata: by ? { author: by } : undefined,
      parts: [
        { type: "text", text: action === "create" ? prompt : String(detail.message) },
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
