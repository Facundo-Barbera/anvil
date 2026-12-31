import { Button } from "@anvil/ui/button";
import { EmptyState } from "@anvil/ui/empty-state";
import { PageHeader } from "@anvil/ui/page-header";
import { MessagesSquare } from "lucide-react";
import Link from "next/link";
import { listPlans, planView } from "@/lib/plans/list";
import { requireAccess } from "@/lib/session";
import { Revalidate } from "../revalidate";
import { PlanTable } from "./plan-table";
import { WatchPlans } from "./watch-plans";

export default async function Plans({ searchParams }: PageProps<"/plans">) {
  const { id } = await requireAccess("passkey");
  const view = planView.parse(await searchParams);
  const list = await listPlans(id, view);

  return (
    <>
      <PageHeader title="Plans" />
      {/* Every view of the list is kept by itself in the browser, so each one is looked at. */}
      <Revalidate key={list.at} at={list.at} />
      <WatchPlans />
      {list.every === 0 ? (
        <EmptyState
          title="No plans yet"
          description="A thread writes a plan when it was started with Plan first, or when its project has an approval step in .anvil/workflow.yml."
        >
          <Button asChild>
            <Link href="/threads">
              <MessagesSquare aria-hidden />
              See threads
            </Link>
          </Button>
        </EmptyState>
      ) : (
        <PlanTable list={list} view={{ ...view, page: list.page }} />
      )}
    </>
  );
}
