import "server-only";
import { describeAudit, listAudit } from "@/lib/audit/log";
import { threads } from "@/lib/delegation/sources";
import { connection } from "@/lib/router/server";
import type { Owner } from "@/lib/session";
import { messagesOf, sentOf } from "./messages";

// Everything the page of a thread shows, in one answer that the browser keeps.
export async function loadView(owner: Owner, id: string) {
  const found = await threads.get(owner.id, id);
  if (!found) return null;
  const { mark, pace, thread, parts, artifacts, cost } = found;
  const store = connection()?.artifacts;
  const [files, pushes, messages, sent] = await Promise.all([
    store ? store.withLinks(id, artifacts).catch(() => null) : null,
    // Only a thread that may write has pushed.
    thread.access === "write" ? listAudit(owner.email, { threadId: id }) : null,
    messagesOf(thread, parts, store),
    sentOf(thread, store),
  ]);
  return {
    mark,
    pace,
    thread,
    cost,
    files,
    pushes: (pushes?.entries ?? [])
      .filter(({ action }) => action === "write_published")
      .map((entry) => ({ id: entry.id, at: entry.occurred_at, title: describeAudit(entry) })),
    messages,
    sent,
  };
}

export type ThreadView = NonNullable<Awaited<ReturnType<typeof loadView>>>;
