import { Button } from "@anvil/ui/button";
import { Field, Textarea } from "@anvil/ui/field";
import { Notice } from "@anvil/ui/notice";
import { PageHeader } from "@anvil/ui/page-header";
import { ArrowLeft, Ban, CircleStop, FileCheck, GitPullRequest } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { listAudit } from "@/lib/audit/log";
import type { ThreadDetail } from "@/lib/contracts/pr7";
import { threads } from "@/lib/delegation/sources";
import { threadCost } from "@/lib/machines/owner";
import { connection } from "@/lib/router/server";
import { requireAccess } from "@/lib/session";
import { ActionDialog } from "../../action-dialog";
import { duration } from "../format";
import { Refresh } from "../refresh";
import { Section } from "../section";
import { StateLabel } from "../state-label";
import { cancelThread, stopThread } from "../thread-actions";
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
      {["queued", "running"].includes(thread.state) && (
        <ActionDialog
          trigger="Stop machine"
          icon={<CircleStop aria-hidden />}
          title="Stop this machine?"
          description="It stops now, and work since the last save may be lost. The thread is kept, and you can continue it later."
          cancel="Keep it running"
          action={stopThread.bind(null, thread.id)}
        />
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
            <Textarea name="reason" maxLength={2000} />
          </Field>
        </ActionDialog>
      )}
    </>
  );
}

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
          <p>It keeps going. Stop the machine if you do not need it.</p>
        </Notice>
      )}
      {failure &&
        (failure.code === "stopped_by_owner" ? (
          <Notice kind="info" title={failure.message}>
            <p>The thread is kept. Continue it below and its machine starts again.</p>
          </Notice>
        ) : (
          <Notice kind="error" title={failure.message}>
            <p>Code: {failure.code}. Continue the thread below when you are ready.</p>
          </Notice>
        ))}
    </>
  );
}

function replyTo({ state, waitingFor }: ThreadDetail) {
  if (waitingFor === "reply") return { label: "Your answer", send: "Send answer" };
  if (state === "done" || state === "failed") return { label: "What should it do next?", send: "Continue thread" };
}

export default async function Thread({ params }: PageProps<"/threads/[id]">) {
  await requireAccess("passkey");
  const id = decodeURIComponent((await params).id);
  const thread = await threads.get(id);
  if (!thread) notFound();
  const [audit, cost, files] = await Promise.all([
    listAudit({ threadId: id }),
    threadCost(id),
    connection()
      ?.artifacts.list(id, {})
      .catch(() => null) ?? null,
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
      <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="grid min-w-0 gap-8 *:min-w-0">
          <Notices thread={thread} />
          <Section title="Conversation">
            <Conversation
              key={thread.state_version}
              threadId={thread.id}
              stateVersion={thread.state_version}
              messages={messagesOf(thread)}
              working={working}
              reply={replyTo(thread)}
            />
          </Section>
          {thread.pushed && <Outputs pushed={thread.pushed} />}
          <Files page={files} />
          <History thread={thread} pushes={audit.entries.filter(({ action }) => action === "write_published")} />
        </div>
        <aside className="grid min-w-0 gap-6 *:min-w-0">
          <PlanUsed thread={thread} />
          <TimeAndCost turns={thread.turns} cost={cost} />
          <Details thread={thread} />
        </aside>
      </div>
      {working && <Refresh />}
    </>
  );
}
