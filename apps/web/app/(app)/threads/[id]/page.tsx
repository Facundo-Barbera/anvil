import type { FailureCode } from "@anvil/protocol";
import { Button } from "@anvil/ui/button";
import { Field, Textarea } from "@anvil/ui/field";
import { Notice } from "@anvil/ui/notice";
import { PageHeader } from "@anvil/ui/page-header";
import { ArrowLeft, Ban, FileCheck, GitPullRequest } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { listAudit } from "@/lib/audit/log";
import type { ArtifactPage } from "@/lib/artifacts";
import type { ThreadDetail } from "@/lib/delegation/sources";
import { threads } from "@/lib/delegation/sources";
import { threadCost } from "@/lib/machines/owner";
import { connection } from "@/lib/router/server";
import { requireAccess } from "@/lib/session";
import { listParts } from "@/lib/threads/parts";
import { ActionDialog } from "../../action-dialog";
import { duration } from "../format";
import { Refresh } from "../refresh";
import { StateLabel } from "../state-label";
import { cancelThread } from "../thread-actions";
import { Conversation } from "./conversation";
import { Details, Files, Outputs, PlanUsed, TimeAndCost } from "./facts";
import { History } from "./history";
import { messagesOf } from "./messages";

function Actions({ thread }: { thread: ThreadDetail }) {
  const pullRequest = thread.pushed?.pull_request_url;
  return (
    <>
      {thread.waitingFor === "approval" && (
        <Button asChild variant="default">
          <Link href={`/approvals/${thread.id}`}>
            <FileCheck aria-hidden />
            Review plan version {thread.latestPlan}
          </Link>
        </Button>
      )}
      {pullRequest && (
        <Button asChild variant="default">
          <a href={pullRequest}>
            <GitPullRequest aria-hidden />
            Open pull request
          </a>
        </Button>
      )}
      {["queued", "running", "waiting"].includes(thread.state) && (
        <ActionDialog
          trigger="Cancel thread"
          icon={<Ban aria-hidden />}
          title="Cancel this thread?"
          description="The work stops. A canceled thread cannot be continued."
          cancel="Keep thread"
          action={cancelThread.bind(null, thread.id)}
        >
          <Field label="Reason" note="optional">
            <Textarea name="reason" />
          </Field>
        </ActionDialog>
      )}
    </>
  );
}

const reasons: Record<FailureCode, string> = {
  boot_failed: "The machine could not start the work",
  agent_error: "Claude stopped before the work was done",
  step_failed: "A step of the project failed",
  stopped_by_owner: "You stopped the machine",
  rate_limited: "Claude reached its usage limit",
  workflow_invalid: "The project's workflow file has a mistake",
  access_unavailable: "The repository could not be opened",
};

function Notices({ thread: { silentMs, longTask, turns, failure } }: { thread: ThreadDetail }) {
  return (
    <>
      {silentMs !== null && (
        <Notice kind="warning" title={`The machine last answered ${duration(silentMs)} ago`}>
          <p>After 10 minutes of silence it is cleaned up and the thread fails. You can continue the thread then.</p>
        </Notice>
      )}
      {longTask && (
        <Notice kind="info" title={`This task has been running for ${duration(turns.at(-1)?.ms ?? 0)}`}>
          <p>It keeps going by itself.</p>
        </Notice>
      )}
      {failure && (
        <Notice
          kind={failure.code === "stopped_by_owner" ? "info" : "error"}
          title={reasons[failure.code as FailureCode] ?? "The work stopped before it was done"}
        >
          {failure.code !== "stopped_by_owner" && <p>{failure.message}</p>}
          <p>The thread is kept. Continue it with a new message and its machine starts again.</p>
        </Notice>
      )}
    </>
  );
}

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

export const maxDuration = 60;

export default async function Thread({ params }: PageProps<"/threads/[id]">) {
  await requireAccess("passkey");
  const id = decodeURIComponent((await params).id);
  const thread = await threads.get(id);
  if (!thread) notFound();
  const [audit, cost, files, parts] = await Promise.all([
    listAudit({ threadId: id }),
    threadCost(id),
    filesOf(id).catch(() => null),
    listParts(id),
  ]);

  const working = thread.state === "queued" || thread.state === "running";
  return (
    <>
      <PageHeader
        title={thread.title}
        back={
          <Link href="/threads" className="inline-flex items-center gap-2">
            <ArrowLeft aria-hidden className="size-4" />
            Threads
          </Link>
        }
        status={<StateLabel thread={thread} />}
        actions={<Actions thread={thread} />}
      />
      <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="grid min-w-0 gap-8 *:min-w-0">
          <Conversation
            threadId={thread.id}
            version={thread.state_version}
            state={thread.state}
            messages={await messagesOf(thread, parts, connection()?.artifacts)}
            model={thread.model}
          />
          <Notices thread={thread} />
        </div>
        <aside className="grid min-w-0 gap-6 *:min-w-0">
          {thread.pushed && <Outputs pushed={thread.pushed} />}
          <Files files={files} />
          {thread.latestPlan && <PlanUsed thread={thread} />}
          <TimeAndCost state={thread.state} turns={thread.turns} cost={cost} />
          <Details thread={thread} />
          <History thread={thread} pushes={audit.entries.filter(({ action }) => action === "write_published")} />
        </aside>
      </div>
      {working && <Refresh />}
    </>
  );
}
