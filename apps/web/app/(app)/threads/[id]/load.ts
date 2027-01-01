import "server-only";
import { listClaudeAccounts, offeredModels } from "@/lib/claude/accounts";
import { describeAudit, listAudit } from "@/lib/audit/log";
import { threads } from "@/lib/delegation/sources";
import { filesToView } from "@/lib/files";
import type { Owner } from "@/lib/session";
import { offeredOn } from "../../agent-choice";
import { attachedTo, messagesOf, sentOf } from "./messages";

// Everything the page of a thread shows, in one answer that the browser keeps.
export async function loadView(owner: Owner, id: string) {
  const found = await threads.get(owner.id, id);
  if (!found) return null;
  const { mark, pace, thread, parts, artifacts, cost } = found;
  const [files, pushes, accounts, offered] = await Promise.all([
    filesToView(artifacts.length > 0 || attachedTo(thread)),
    // Only a thread that may write has pushed.
    thread.access === "write" ? listAudit(owner, { threadId: id }) : null,
    listClaudeAccounts(owner.id, thread.agent),
    thread.agent === "opencode" ? offeredModels(owner.id) : [],
  ]);
  return {
    mark,
    pace,
    thread,
    cost,
    files: artifacts.map((item) => files.artifact({ ...item, thread_id: id })),
    pushes: (pushes?.entries ?? [])
      .filter(({ action }) => action === "write_published")
      .map((entry) => ({ id: entry.id, at: entry.occurred_at, title: describeAudit(entry) })),
    messages: messagesOf(thread, parts, files),
    sent: sentOf(thread, files),
    accounts,
    models: offeredOn(offered, thread.claude ?? undefined),
  };
}

export type ThreadView = NonNullable<Awaited<ReturnType<typeof loadView>>>;
