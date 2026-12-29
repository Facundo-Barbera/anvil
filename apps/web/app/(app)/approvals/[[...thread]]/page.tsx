import { Button } from "@anvil/ui/button";
import { EmptyState } from "@anvil/ui/empty-state";
import { PageHeader } from "@anvil/ui/page-header";
import { ArrowLeft, Bot, FileCheck, Layers, MessagesSquare } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { listPlannedThreads, type PlannedThread } from "@/lib/plans/threads";
import { requireAccess } from "@/lib/session";
import { When } from "../../threads/when";
import { PlanReview } from "../plan-review";

function decided({ state, approved_plan_version, latest_plan_version }: PlannedThread) {
  if (approved_plan_version === latest_plan_version) return `Version ${latest_plan_version} is approved`;
  if (state === "canceled") return "This thread was canceled";
  return `Version ${latest_plan_version} is not waiting for you`;
}

export default async function Approvals({ params, searchParams }: PageProps<"/approvals/[[...thread]]">) {
  await requireAccess("passkey");
  const [id, ...rest] = (await params).thread ?? [];
  const { from, version } = await searchParams;
  const planned = await listPlannedThreads();
  const queue = planned
    .filter(({ waiting_for }) => waiting_for === "approval")
    .sort((a, b) => Date.parse(a.plan.created_at) - Date.parse(b.plan.created_at));
  const thread = id ? planned.find((item) => item.id === id) : queue[0];
  if (rest.length || (id && !thread)) notFound();

  if (!thread)
    return (
      <>
        <PageHeader title="Approvals" />
        <EmptyState
          title="No plans to review"
          description="When a thread wants to change something, its plan waits here for you. Bots you trust can also approve for you, one project at a time."
        >
          <Button asChild>
            <Link href="/bots">
              <Bot aria-hidden />
              Choose who can approve
            </Link>
          </Button>
        </EmptyState>
      </>
    );

  if (thread.waiting_for !== "approval")
    return (
      <>
        <PageHeader title="Approvals" />
        <EmptyState title={decided(thread)} description="Every decision is kept in the thread and in the audit log.">
          {queue.length > 0 && (
            <Button asChild variant="default">
              <Link href={`/approvals/${queue[0].id}`}>
                <FileCheck aria-hidden />
                Next plan
              </Link>
            </Button>
          )}
          <Button asChild>
            <Link href={`/plans/${thread.id}`}>
              <Layers aria-hidden />
              Open plan
            </Link>
          </Button>
          <Button asChild>
            <Link href={`/threads/${thread.id}`}>
              <MessagesSquare aria-hidden />
              Open thread
            </Link>
          </Button>
        </EmptyState>
      </>
    );

  return (
    <>
      <PageHeader
        title="Approvals"
        back={
          id && (
            <Link href="/approvals" className="inline-flex items-center gap-2 text-sm md:hidden">
              <ArrowLeft aria-hidden className="size-4" />
              All plans to review
            </Link>
          )
        }
      />
      <div className="grid items-start gap-6 *:min-w-0 lg:grid-cols-[15.5rem_minmax(0,1fr)] lg:gap-8">
        <nav aria-label="Plans to review" className={`grid gap-2 ${id ? "max-md:hidden" : ""}`}>
          {queue.map((item) => (
            <Link
              key={item.id}
              href={`/approvals/${item.id}`}
              aria-current={item === thread ? "page" : undefined}
              className="grid gap-1 rounded-lg border bg-card p-3 text-foreground no-underline wrap-anywhere hover:bg-accent md:aria-[current]:border-2 md:aria-[current]:border-foreground"
            >
              <strong>{item.title}</strong>
              <span className="text-sm text-muted-foreground">
                {item.project?.name ?? "No project"}, version {item.latest_plan_version}
              </span>
              <span className="text-sm text-muted-foreground">
                Waiting since <When at={item.plan.created_at} />
              </span>
            </Link>
          ))}
        </nav>
        <div className={`grid gap-6 *:min-w-0 ${id ? "" : "max-md:hidden"}`}>
          <PlanReview thread={thread} from={from?.toString()} linked={version?.toString()} />
        </div>
      </div>
    </>
  );
}
