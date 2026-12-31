import { Button } from "@anvil/ui/button";
import { EmptyState } from "@anvil/ui/empty-state";
import { Item, ItemList } from "@anvil/ui/item-list";
import { PageHeader } from "@anvil/ui/page-header";
import { Layers, MessagesSquare } from "lucide-react";
import Link from "next/link";
import { listPlannedThreads } from "@/lib/plans/threads";
import { requireAccess } from "@/lib/session";
import { shortTitle } from "@/lib/threads/title";
import { Revalidate } from "../revalidate";
import { PlanStatus } from "./plan-status";
import { WatchPlans } from "./watch-plans";

const now = () => Date.now();

export default async function Plans() {
  const { id } = await requireAccess("passkey");
  const planned = await listPlannedThreads(id);

  return (
    <>
      <PageHeader title="Plans" />
      <Revalidate at={now()} />
      <WatchPlans />
      {planned.length === 0 ? (
        <EmptyState
          title="No plans yet"
          description="A thread writes a plan only when its project has an approval step in .anvil/workflow.yml. Those plans are kept here."
        >
          <Button asChild>
            <Link href="/threads">
              <MessagesSquare aria-hidden />
              See threads
            </Link>
          </Button>
        </EmptyState>
      ) : (
        <section className="grid gap-3">
          <p className="text-sm text-muted-foreground">
            Every plan a thread wrote, with all its versions. Stored versions never change.
          </p>
          <ItemList>
            {planned.map((thread) => (
              <Item
                key={thread.id}
                icon={Layers}
                title={<Link href={`/plans/${thread.id}`} className="target">{shortTitle(thread.title)}</Link>}
                action={<PlanStatus thread={thread} />}
              >
                <p className="text-sm text-muted-foreground">
                  {thread.project?.name ?? "No project"}, {thread.plan.type}, {thread.latest_plan_version}{" "}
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
