import { Button } from "@anvil/ui/button";
import { CopyText } from "@anvil/ui/copy-text";
import { PageHeader } from "@anvil/ui/page-header";
import { ArrowLeft, FileCheck, LayoutTemplate, MessagesSquare, Pencil } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { threads } from "@/lib/delegation/sources";
import { comparePlans } from "@/lib/plans/compare";
import { listMockups } from "@anvil/server/mockups/store";
import { readPlan } from "@anvil/server/plans/store";
import { runsOfPlan } from "@anvil/server/plans/run";
import { flowInWords } from "@anvil/server/plans/streams";
import { listDecisions, readApproval, readPlannedThread, readRemarks, readResponse } from "@anvil/server/plans/threads";
import { requireAccess } from "@/lib/session";
import { choiceOf } from "@anvil/server/threads/choice";
import { Revalidate } from "../../revalidate";
import { When } from "../../threads/when";
import { PlanDecisions } from "../plan-decisions";
import { PlanFlow } from "../plan-flow";
import { PlanQuotes } from "../plan-quotes";
import { PlanReview } from "../plan-review";
import { PlanStatus } from "../plan-status";
import { PlanView } from "../plan-view";
import { PlanWork } from "../plan-work";
import { WatchPlans } from "../watch-plans";

const now = () => Date.now();

export default async function Plan({ params, searchParams }: PageProps<"/plans/[thread]">) {
  const owner = await requireAccess("passkey");
  const { thread: id } = await params;
  const { version: requested, from } = await searchParams;
  const thread = await readPlannedThread(owner.id, id);
  if (!thread) notFound();
  const [versions, decisions, mockups] = await Promise.all([threads.planVersions(id), listDecisions(id), listMockups({ ownerId: owner.id, projectIds: null }, { planId: id })]);
  const shown = requested === undefined ? versions[0] : versions.find(({ version }) => version === Number(requested));
  const plan = shown && (await readPlan(id, shown.version));
  // One without a type was never a plan, see lib/plans/threads.ts.
  if (!plan || !plan.spec.plan_type) notFound();
  // Before the decision there is no work to show.
  const [work, response, approval] =
    thread.waiting_for === "approval" ? [null, null, null] : await Promise.all([threads.get(owner.id, id), readResponse(id), readApproval(id)]);
  const approved = plan.version === thread.approved_plan_version;
  const runs = approved ? await runsOfPlan(owner.id, id) : [];
  // The thread did nothing since the flow took over: only the two changes that ended it.
  const handedOver = approval?.handed_over === true && thread.state_version === approval.state_version + 2;
  const waiting = thread.waiting_for === "approval";
  const latest = plan.version === thread.latest_plan_version;

  return (
    <>
      <Revalidate at={now()} />
      <WatchPlans thread={id} />
      <PageHeader
        title={plan.spec.title}
        back={
          <Link href="/plans" className="target inline-flex items-center gap-2 text-sm">
            <ArrowLeft aria-hidden className="size-4" />
            All plans
          </Link>
        }
        status={<PlanStatus thread={thread} version={plan.version} />}
        actions={
          <>
            {waiting && (
              <Button asChild variant="primary">
                <Link href={latest ? "#decision" : `/plans/${id}`}>
                  <FileCheck aria-hidden />
                  {latest ? "Go to decision" : `Review version ${thread.latest_plan_version}`}
                </Link>
              </Button>
            )}
            <Button asChild>
              <Link href={`/plans/${id}/edit${latest ? "" : `?version=${plan.version}`}`}>
                <Pencil aria-hidden />
                {latest ? "Edit" : `Edit from version ${plan.version}`}
              </Link>
            </Button>
            {mockups.length > 0 && (
              <Button asChild>
                <Link href={`/mockups?plan=${id}`} prefetch={false}>
                  <LayoutTemplate aria-hidden />
                  {mockups.length === 1 ? "1 mockup" : `${mockups.length} mockups`}
                </Link>
              </Button>
            )}
            {thread.place !== "plan" && (
              <Button asChild>
                <Link href={`/threads/${id}`}>
                  <MessagesSquare aria-hidden />
                  Open thread
                </Link>
              </Button>
            )}
          </>
        }
      />
      {versions.length > 1 && (
        <nav aria-label="Plan version" className="flex flex-wrap gap-1">
          {versions.toReversed().map(({ version, createdByName }) => (
            <Button key={version} asChild variant={version === plan.version ? "soft" : "ghost"}>
              <Link
                href={`/plans/${id}?version=${version}`}
                aria-current={version === plan.version ? "page" : undefined}
              >
                Version {version}
                <span className="font-normal text-muted-foreground">by {createdByName}</span>
              </Link>
            </Button>
          ))}
        </nav>
      )}
      <p className="text-sm text-muted-foreground">
        Written by {shown.createdByName}, <When at={shown.createdAt} />. Type {plan.spec.plan_type.replace("-", " ")}.
        {plan.spec.identity.base_commit && (
          <>
            {" "}
            Base commit <CopyText label="base commit" value={plan.spec.identity.base_commit} />
          </>
        )}{" "}
        sha256 <CopyText label="sha256" value={plan.sha256} />
      </p>
      <PlanDecisions decisions={decisions} versions={versions} bot={thread.client?.name ?? null} shown={plan} />
      {approved && (
        <PlanFlow
          threadId={id}
          version={plan.version}
          runs={runs.map((run) => ({ id: run.id, createdAt: run.created_at }))}
          words={thread.project?.repository ? flowInWords(plan.spec) : null}
        />
      )}
      {work && latest && !handedOver && <PlanWork thread={work.thread} response={response} />}
      {waiting && latest ? (
        <PlanReview
          ownerId={owner.id}
          thread={thread}
          plan={plan}
          older={versions.map(({ version }) => version).filter((version) => version < plan.version)}
          from={from?.toString()}
        />
      ) : (
        <div className="grid gap-4">
          {thread.state !== "canceled" && <PlanQuotes threadId={id} waiting={waiting} latest={thread.latest_plan_version} />}
          <PlanView
            key={plan.version}
            sections={comparePlans(plan.spec)}
            remarks={await readRemarks(thread, plan.version)}
            choice={choiceOf(thread)}
            flow={Boolean(thread.project?.repository)}
            answered={approved ? Object.fromEntries((approval?.answers ?? []).map(({ section_id, text }) => [section_id, text])) : undefined}
          />
        </div>
      )}
    </>
  );
}
