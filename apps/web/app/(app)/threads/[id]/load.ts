import "server-only";
import type { ArtifactPage } from "@/lib/artifacts";
import { describeAudit, listAudit } from "@/lib/audit/log";
import { threads } from "@/lib/delegation/sources";
import { threadCost } from "@/lib/machines/owner";
import { connection } from "@/lib/router/server";
import type { Owner } from "@/lib/session";
import { listParts } from "@/lib/threads/parts";
import { messagesOf, sentOf } from "./messages";

async function filesOf(id: string) {
  const store = connection()?.artifacts;
  if (!store) return null;
  const files: ArtifactPage["items"] = [];
  let cursor: string | undefined;
  do {
    const page = await store.list(id, { cursor });
    files.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return files;
}

// Everything the page of a thread shows, in one answer that the browser keeps.
export async function loadView(owner: Owner, id: string) {
  const [thread, audit, cost, files, parts] = await Promise.all([
    threads.get(owner.id, id),
    listAudit(owner.email, { threadId: id }),
    threadCost(id),
    filesOf(id).catch(() => null),
    listParts(id),
  ]);
  if (!thread) return null;
  const pushes = audit.entries.filter(({ action }) => action === "write_published");
  return {
    thread,
    cost,
    files,
    pushes: pushes.map((entry) => ({ id: entry.id, at: entry.occurred_at, title: describeAudit(entry) })),
    messages: await messagesOf(thread, parts, connection()?.artifacts),
    sent: await sentOf(thread, connection()?.artifacts),
  };
}

export type ThreadView = NonNullable<Awaited<ReturnType<typeof loadView>>>;
