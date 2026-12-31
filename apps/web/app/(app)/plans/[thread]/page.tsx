import { Button } from "@anvil/ui/button";
import { Card, CardTitle } from "@anvil/ui/card";
import { CopyText } from "@anvil/ui/copy-text";
import { PageHeader } from "@anvil/ui/page-header";
import { ArrowLeft, FileCheck, MessagesSquare } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { threads } from "@/lib/delegation/sources";
import { comparePlans } from "@/lib/plans/compare";
import { readPlan } from "@/lib/plans/store";
import { listPlannedThreads, readResponse } from "@/lib/plans/threads";
import { requireAccess } from "@/lib/session";
import { serverClient } from "@/lib/supabase/server";
import { Revalidate } from "../../revalidate";
import { When } from "../../threads/when";
import { PlanReview } from "../plan-review";
import { PlanStatus } from "../plan-status";
import { PlanWork } from "../plan-work";
import { SectionBody } from "../section-body";
import { WatchPlans } from "../watch-plans";

const now = () => Date.now();

export default async function Plan({ params, searchParams }: PageProps<"/plans/[thread]">) {
  const owner = await requireAccess("passkey");
  const { thread: id } = await params;
  const { version: requested, from } = await searchParams;
  const [planned, versions] = await Promise.all([listPlannedThreads(owner.id), threads.planVersions(id)]);
  const thread = planned.find((item) => item.id === id);
  const shown = requested === undefined ? versions[0] : versions.find(({ version }) => version === Number(requested));
  const plan = shown && (await readPlan(await serverClient(), id, shown.version));
  if (!thread || !plan) notFound();
  // Before the decision there is no work to show.
  const [work, response] = thread.waiting_for === "approval" ? [null, null] : await Promise.all([threads.get(owner.id, id), readResponse(id)]);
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
              <Link href={`/threads/${id}`}>
                <MessagesSquare aria-hidden />
                Open thread
              </Link>
            </Button>
          </>
        }
      />
      {versions.length > 1 && (
        <nav aria-label="Plan version" className="flex flex-wrap gap-1">
          {versions.toReversed().map(({ version }) => (
            <Button key={version} asChild variant={version === plan.version ? "soft" : "ghost"}>
              <Link
                href={`/plans/${id}?version=${version}`}
                aria-current={version === plan.version ? "page" : undefined}
              >
                Version {version}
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
      {work && latest && <PlanWork thread={work.thread} response={response} />}
      {waiting && latest ? (
        <PlanReview
          thread={thread}
          plan={plan}
          older={versions.map(({ version }) => version).filter((version) => version < plan.version)}
          from={from?.toString()}
        />
      ) : (
        <div className="grid gap-4">
          {comparePlans(plan.spec).map((section) => (
            <Card key={section.id}>
              <CardTitle>{section.title}</CardTitle>
              <SectionBody section={section} />
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
