import { Button } from "@anvil/ui/button";
import { EmptyState } from "@anvil/ui/empty-state";
import { Item, ItemList } from "@anvil/ui/item-list";
import { PageHeader } from "@anvil/ui/page-header";
import { Layers, Plus } from "lucide-react";
import Link from "next/link";
import { listPlannedThreads } from "@/lib/plans/threads";
import { requireAccess } from "@/lib/session";
import { shortTitle } from "@/lib/threads/title";
import { Revalidate } from "../revalidate";
import { PlanStatus } from "./plan-status";
import { WatchPlans } from "./watch-plans";
import { WorkState } from "./work-state";

const now = () => Date.now();

export default async function Plans() {
  const { id } = await requireAccess("passkey");
  const planned = await listPlannedThreads(id);

  const newPlan = (
    <Button asChild variant="primary">
      <Link href="/plans/new">
        <Plus aria-hidden />
        New plan
      </Link>
    </Button>
  );

  return (
    <>
      <PageHeader title="Plans" actions={planned.length > 0 && newPlan} />
      <Revalidate at={now()} />
      <WatchPlans />
      {planned.length === 0 ? (
        <EmptyState
          title="No plans yet"
          description="Write one yourself, or let a bot do it. A thread also writes one when it was started with Plan first, or when its project has an approval step in .anvil/workflow.yml."
        >
          {newPlan}
        </EmptyState>
      ) : (
        <section className="grid gap-3">
          <p className="text-sm text-muted-foreground">
            Every plan, with all its versions, whoever wrote them. Stored versions never change.
          </p>
          <ItemList>
            {planned.map((thread) => (
              <Item
                key={thread.id}
                icon={Layers}
                title={<Link href={`/plans/${thread.id}`} className="target">{shortTitle(thread.title)}</Link>}
                action={
                  <span className="flex flex-wrap items-center gap-x-5 gap-y-1">
                    {thread.waiting_for !== "approval" && thread.place !== "plan" && <WorkState id={thread.id} />}
                    <PlanStatus thread={thread} />
                  </span>
                }
              >
                <p className="text-sm text-muted-foreground">
                  {thread.project?.name ?? "No project"}, {thread.plan.type?.replace("-", " ") ?? "unknown type"}, {thread.latest_plan_version}{" "}
                  {thread.latest_plan_version === 1 ? "version" : "versions"}
                </p>
              </Item>
            ))}
          </ItemList>
        </section>
      )}
    </>
  );
}
