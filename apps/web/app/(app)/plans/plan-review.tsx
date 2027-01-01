import { Button } from "@anvil/ui/button";
import { DiffLegend } from "@anvil/ui/diff-view";
import { Notice } from "@anvil/ui/notice";
import { FileText, GitCompare } from "lucide-react";
import Link from "next/link";
import { loadAccounts } from "@anvil/server/accounts/accounts";
import { comparePlans } from "@/lib/plans/compare";
import { readPlan, type StoredPlan } from "@anvil/server/plans/store";
import { flowInWords } from "@anvil/server/plans/streams";
import { readRemarks, type PlannedThread } from "@anvil/server/plans/threads";
import { serverClient } from "@/lib/supabase/server";
import { choiceOf } from "@anvil/server/threads/choice";
import { botLabel } from "@anvil/server/tokens/bot-name";
import { offeredBy } from "../account-choice";
import { ReviewForm } from "./review-form";

type Props = { ownerId: string; thread: PlannedThread; plan: StoredPlan; older: number[]; from?: string };

export async function PlanReview({ ownerId, thread, plan, older, from }: Props) {
  const { id } = thread;
  const client = await serverClient();
  const base = from === undefined ? older[0] : older.find((version) => version === Number(from));
  const [old, asked, accounts] = await Promise.all([base ? readPlan(client, id, base) : null, base ? readRemarks(thread, base) : [], loadAccounts(ownerId)]);

  const sections = comparePlans(plan.spec, old?.spec);
  const count = (status: string) => sections.filter((section) => section.status === status).length;
  // Below the sections that these are now.
  const remarks = asked.map((remark) => ({ ...remark, section_id: sections.find(({ previousId }) => previousId === remark.section_id)?.id ?? remark.section_id }));

  return (
    <>
      {thread.place === "plan" && (
        <p className="text-sm text-muted-foreground">
          No thread works on this plan yet. Approve it to start the work, edit it yourself, or request changes and a thread writes the next version.
        </p>
      )}
      {thread.project?.repository && thread.access === "read" && (
        <Notice kind="info" title="As a thread this plan can only read the repository">
          <p>{thread.client ? botLabel(thread.client.name) : "Whoever started it"} did not get write access. As a flow it can change the project.</p>
        </Notice>
      )}
      {older.length > 0 && (
        <section className="grid gap-3">
          <nav aria-label="Compare with" className="flex flex-wrap gap-1">
            {[0, ...older.toReversed()].map((version) => {
              const current = version === (base ?? 0);
              return (
                <Button key={version} asChild variant={current ? "soft" : "ghost"}>
                  <Link
                    href={`/plans/${id}?from=${version}`}
                    scroll={false}
                    aria-current={current ? "true" : undefined}
                  >
                    {version ? <GitCompare aria-hidden /> : <FileText aria-hidden />}
                    {version ? `Compare with version ${version}` : "Whole plan"}
                  </Link>
                </Button>
              );
            })}
          </nav>
          {old && (
            <>
              <p>
                {count("changed")} changed, {count("new")} new, {count("removed")} removed, {count("same")} the same
              </p>
              <DiffLegend />
            </>
          )}
        </section>
      )}
      <ReviewForm
        key={`${id}:${plan.version}`}
        threadId={id}
        plan={{ version: plan.version, sha256: plan.sha256 }}
        sections={sections}
        choice={choiceOf(thread)}
        noCredits={Boolean(thread.claude?.no_usage_credits)}
        offered={offeredBy(accounts, accounts.accounts.find((account) => account.id === thread.claude?.id))}
        // A flow that is waiting for this thread needs its work, so that one cannot go to another flow.
        flow={thread.project?.repository && !thread.recipe_run_id ? flowInWords(plan.spec) : null}
        before={old?.version}
        remarks={remarks}
      />
    </>
  );
}
