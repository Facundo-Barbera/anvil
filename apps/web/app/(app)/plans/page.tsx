import { Button } from "@anvil/ui/components/ui/button";
import { EmptyState } from "@anvil/ui/empty-state";
import { PageHeader } from "@anvil/ui/page-header";
import { LayoutGrid, LayoutTemplate, Plus } from "lucide-react";
import Link from "next/link";
import { listPlans, planView } from "@/lib/plans/list";
import { requireAccess } from "@/lib/session";
import { Revalidate } from "../revalidate";
import { listMockups } from "./mockups/listed";
import { PlanTable } from "./plan-table";
import { WatchPlans } from "./watch-plans";

export default async function Plans({ searchParams }: PageProps<"/plans">) {
  const { id } = await requireAccess("passkey");
  const view = planView.parse(await searchParams);
  const [list, mockups] = await Promise.all([listPlans(id, view), listMockups(id, view)]);

  const newPlan = (
    <Button render={<Link href="/plans/new" />}>
      <Plus aria-hidden />
      New plan
    </Button>
  );

  return (
    <>
      <PageHeader
        title="Plans"
        actions={
          <>
            {list.every > 0 && newPlan}
            <Button variant="secondary" render={<Link href="/mockups" prefetch={false} />}>
              <LayoutTemplate aria-hidden />
              Mockups
            </Button>
            <Button variant="ghost" render={<Link href="/plans/mockups" prefetch={false} />}>
              <LayoutGrid aria-hidden />
              Redesign of anvil
            </Button>
          </>
        }
      />
      {/* Every view of the list is kept by itself in the browser, so each one is looked at. */}
      <Revalidate key={list.at} at={list.at} />
      <WatchPlans />
      {list.every === 0 ? (
        <EmptyState
          title="No plans yet"
          description="Write one yourself, or let a bot do it. A thread also writes one when it was started with Plan first, or when its project has an approval step in .anvil/workflow.yml."
        >
          {newPlan}
        </EmptyState>
      ) : (
        <PlanTable list={list} mockups={mockups} view={{ ...view, page: list.page }} />
      )}
    </>
  );
}
