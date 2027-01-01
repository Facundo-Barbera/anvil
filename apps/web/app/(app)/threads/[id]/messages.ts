import type { Agent, Attachment, ThreadPart } from "@anvil/protocol";
import type { UIMessage } from "ai/ui";
import type { ThreadDetail } from "@/lib/delegation/sources";
import { attachmentsOf } from "@anvil/server/threads/prompt";
import type { ModelUse } from "@anvil/server/threads/types";
import type { listParts } from "@anvil/server/threads/parts";
import type { FilesToView } from "@/lib/files";
import { usedInWords } from "../format";

export type ThreadMessage = UIMessage<
  { author?: string; at?: string; key?: string; ms?: number; used?: string; delivery?: "sending" | "waiting" | "removing" | "delivered" | "undelivered" } | undefined
>;

export const turnMessage = (version: number, parts: ThreadPart[], end?: { ms?: number; used?: string }): ThreadMessage => ({
  id: String(version),
  role: "assistant",
  metadata: { ...end },
  parts: parts as ThreadMessage["parts"],
});

function said({ action, detail }: ThreadDetail["history"][number], prompt: string) {
  if (action === "create") return prompt;
  if (action === "reply") return detail.message ? String(detail.message) : null;
  if (action === "approve") return [`Approved plan version ${detail.plan_version}.`, detail.note].filter(Boolean).join("\n\n");
  if (action === "propose") return `Wrote plan version ${detail.plan_version}.`;
  if (action !== "request_changes") return null;
  const comments = (detail.comments ?? []) as { text: string }[];
  return [`Asked for changes to plan version ${detail.plan_version}.`, ...comments.map(({ text }) => text)].join("\n\n");
}

// Puts each message where the agent got it, and the ones it did not get yet at the end.
export function withSent(messages: ThreadMessage[], sent: ThreadMessage[]) {
  const left = new Map(sent.map((message) => [message.id, message]));
  const placed = messages.flatMap((message) => {
    const { ms, used, ...metadata } = message.metadata ?? {};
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
    if (last && ms !== undefined) last.metadata = { ...last.metadata, ms, used };
    return shown;
  });
  return { placed, left: [...left.values()] };
}

const authorOf = (by: string | null) => (by && by !== "You" ? `${by}, ` : undefined);

export const attachedTo = ({ history, sent }: ThreadDetail) =>
  sent.some(({ attachments, removed_at }) => attachments.length && !removed_at) || history.some((entry) => attachmentsOf(entry).length);

const filesOf = (attached: Attachment[], files: FilesToView) =>
  attached.map((item) => ({ type: "data-file" as const, id: item.id, data: files.attachment(item) }));

export const sentOf = ({ sent, state }: ThreadDetail, files: FilesToView): ThreadMessage[] =>
  sent.filter(({ removed_at }) => !removed_at).map(({ id, message, attachments, by, created_at, delivered_at, removing_at, idempotency_key }) => ({
    id,
    role: "user",
    metadata: {
      author: authorOf(by),
      at: created_at,
      key: idempotency_key ?? undefined,
      delivery: delivered_at ? "delivered" : state === "canceled" ? "undelivered" : removing_at ? "removing" : "waiting",
    },
    parts: [{ type: "text", text: message }, ...filesOf(attachments, files)],
  }));

// What the agent of a turn used. The helpers of Claude do not say their effort, and the details show them. OpenCode has none.
function usedIn(used: ModelUse[], version: number, agent: Agent) {
  const own = used.filter(({ turn, effort }) => turn === version && (effort || agent === "opencode"));
  const words = own.map((use) => usedInWords(use) + (use.fast_refused ? `, fast mode not ${use.fast_refused === "not_said" ? "confirmed" : "given"}` : ""));
  return words.length ? words.join(", then ") : undefined;
}

export function messagesOf(
  { id, history, prompt, turns, used, choice }: ThreadDetail,
  rows: Awaited<ReturnType<typeof listParts>>,
  files: FilesToView,
): ThreadMessage[] {
  const turnOf = (version: number) => rows.filter((row) => row.state_version === version).map(({ part }) => part);

  const messages = history.map((entry): ThreadMessage | null => {
    const { action, detail, by, state_version: version } = entry;
    if (action === "start") {
      const parts = turnOf(version);
      const turn = turns.find((item) => item.version === version);
      return parts.length ? turnMessage(version, parts, { ms: turn?.ms ?? undefined, used: usedIn(used, version, choice.agent) }) : null;
    }
    if (action === "finish") {
      const response = String(detail.response);
      const last = turnOf(version - 1).findLast((part) => part.type === "text");
      return last?.text.trim() === response.trim() ? null : turnMessage(version, [{ type: "text", text: response }]);
    }
    if (action === "propose" && !by) {
      const plan = Number(detail.plan_version);
      return turnMessage(version, [{ type: "text", text: `Plan version ${plan} is ready. [Read the plan](/plans/${id}?version=${plan})` }]);
    }
    const text = said(entry, prompt);
    if (!text) return null;
    return {
      id: String(version),
      role: "user",
      metadata: { author: authorOf(by), at: entry.created_at },
      parts: [{ type: "text", text }, ...filesOf(attachmentsOf(entry), files)],
    };
  });
  return messages.filter((message) => message !== null);
}
