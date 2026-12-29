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
import { listPlannedThreads } from "@/lib/plans/threads";
import { requireAccess } from "@/lib/session";
import { serverClient } from "@/lib/supabase/server";
import { When } from "../../threads/when";
import { PlanStatus } from "../plan-status";
import { SectionBody } from "../section-body";

export default async function Plan({ params, searchParams }: PageProps<"/plans/[thread]">) {
  await requireAccess("passkey");
  const { thread: id } = await params;
  const requested = (await searchParams).version;
  const [planned, versions] = await Promise.all([listPlannedThreads(), threads.planVersions(id)]);
  const thread = planned.find((item) => item.id === id);
  const shown = requested === undefined ? versions[0] : versions.find(({ version }) => version === Number(requested));
  const plan = shown && (await readPlan(await serverClient(), id, shown.version));
  if (!thread || !plan) notFound();

  return (
    <>
      <PageHeader
        title={plan.spec.title}
        back={
          <Link href="/plans" className="inline-flex items-center gap-2 text-sm">
            <ArrowLeft aria-hidden className="size-4" />
            All plans
          </Link>
        }
        status={<PlanStatus thread={thread} version={plan.version} />}
        actions={
          <>
            {thread.waiting_for === "approval" && (
              <Button asChild variant="default">
                <Link href={`/approvals/${id}`}>
                  <FileCheck aria-hidden />
                  Review plan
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
            <Button key={version} asChild variant={version === plan.version ? "default" : "outline"}>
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
        Written by {shown.createdByName}, <When at={shown.createdAt} />. Type {plan.spec.plan_type}.
        {plan.spec.identity.base_commit && (
          <>
            {" "}
            Base commit <CopyText label="base commit" value={plan.spec.identity.base_commit} />
          </>
        )}{" "}
        sha256 <CopyText label="sha256" value={plan.sha256} />
      </p>
      <div className="grid gap-4">
        {comparePlans(plan.spec).map((section) => (
          <Card key={section.id}>
            <CardTitle>{section.title}</CardTitle>
            <SectionBody section={section} />
          </Card>
        ))}
      </div>
    </>
  );
}
