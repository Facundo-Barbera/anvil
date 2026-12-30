import type { Attachment, ThreadPart } from "@anvil/protocol";
import type { UIMessage } from "ai/ui";
import type { ThreadDetail } from "@/lib/delegation/sources";
import { attachmentsOf } from "@/lib/threads/prompt";
import type { listParts } from "@/lib/threads/parts";
import type { ArtifactStore } from "@/lib/artifacts";

export type ThreadMessage = UIMessage<
  { author?: string; at?: string; key?: string; ms?: number; delivery?: "sending" | "waiting" | "delivered" | "undelivered" } | undefined
>;

export const turnMessage = (version: number, parts: ThreadPart[], ms?: number): ThreadMessage => ({
  id: String(version),
  role: "assistant",
  metadata: { ms },
  parts: parts as ThreadMessage["parts"],
});

function said({ action, detail }: ThreadDetail["history"][number], prompt: string) {
  if (action === "create") return prompt;
  if (action === "reply") return detail.message ? String(detail.message) : null;
  if (action === "approve") return [`Approved plan version ${detail.plan_version}.`, detail.note].filter(Boolean).join("\n\n");
  if (action !== "request_changes") return null;
  const comments = (detail.comments ?? []) as { text: string }[];
  return [`Asked for changes to plan version ${detail.plan_version}.`, ...comments.map(({ text }) => text)].join("\n\n");
}

// Puts each message where the agent got it, and the ones it did not get yet at the end.
export function withSent(messages: ThreadMessage[], sent: ThreadMessage[]) {
  const left = new Map(sent.map((message) => [message.id, message]));
  const placed = messages.flatMap((message) => {
    const { ms, ...metadata } = message.metadata ?? {};
    const pieces: ThreadMessage[] = [{ ...message, metadata, parts: [] }];
    for (const part of message.parts) {
      if (part.type !== "data-message") {
        pieces[pieces.length - 1].parts.push(part);
        continue;
      }
      const said = left.get(part.id ?? "");
      if (!said) continue;
      left.delete(said.id);
      pieces.push(
        { ...said, metadata: { ...said.metadata, delivery: "delivered" } },
        { ...message, id: `${message.id}-${said.id}`, metadata, parts: [] },
      );
    }
    const shown = pieces.filter(({ parts }) => parts.length);
    const last = shown.findLast(({ role }) => role === "assistant");
    if (last && ms !== undefined) last.metadata = { ...last.metadata, ms };
    return shown;
  });
  return { placed, left: [...left.values()] };
}

const authorOf = (by: string | null) => (by && by !== "You" ? `${by}, ` : undefined);

const filesOf = async (files: Attachment[], store?: ArtifactStore) =>
  store
    ? Promise.all(
        files.map(async (file) => ({
          type: "file" as const,
          filename: file.name,
          mediaType: file.type,
          url: await store.attachmentUrl(file),
        })),
      )
    : [];

export const sentOf = ({ sent, state }: ThreadDetail, store?: ArtifactStore): Promise<ThreadMessage[]> =>
  Promise.all(
    sent.map(async ({ id, message, attachments, by, created_at, delivered_at, idempotency_key }) => ({
      id,
      role: "user" as const,
      metadata: {
        author: authorOf(by),
        at: created_at,
        key: idempotency_key ?? undefined,
        delivery: delivered_at ? "delivered" : state === "canceled" ? "undelivered" : "waiting",
      } as const,
      parts: [{ type: "text" as const, text: message }, ...(await filesOf(attachments, store))],
    })),
  );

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
    return {
      id: String(version),
      role: "user",
      metadata: { author: authorOf(by), at: entry.created_at },
      parts: [{ type: "text", text }, ...(await filesOf(attachmentsOf(entry), store))],
    };
  });
  return (await Promise.all(messages)).filter((message) => message !== null);
}
