import { Button } from "@anvil/ui/button";
import { DiffLegend } from "@anvil/ui/diff-view";
import { Notice } from "@anvil/ui/notice";
import { FileText, GitCompare } from "lucide-react";
import Link from "next/link";
import { botLabel } from "@/lib/tokens/bot-name";
import { WHOLE_PLAN } from "@/lib/plans/outline";
import { comparePlans } from "@/lib/plans/compare";
import { readPlan, type StoredPlan } from "@/lib/plans/store";
import { flowInWords } from "@/lib/plans/streams";
import { readChangeRequest, type PlannedThread } from "@/lib/plans/threads";
import { serverClient } from "@/lib/supabase/server";
import { choiceOf } from "@/lib/threads/choice";
import { ReviewForm } from "./review-form";

type Props = { thread: PlannedThread; plan: StoredPlan; older: number[]; from?: string };

export async function PlanReview({ thread, plan, older, from }: Props) {
  const { id } = thread;
  const client = await serverClient();
  const base = from === undefined ? older[0] : older.find((version) => version === Number(from));
  const [old, request] = base
    ? await Promise.all([readPlan(client, id, base), readChangeRequest(id, base)])
    : [null, null];

  const sections = comparePlans(plan.spec, old?.spec);
  const count = (status: string) => sections.filter((section) => section.status === status).length;
  const askedBy = request?.actor_kind === "bot" ? (thread.client ? botLabel(thread.client.name) : "A bot") : "You";
  const remarks = (request?.comments ?? []).map(({ section_id, text }) => ({
    sectionId: section_id,
    title:
      section_id === WHOLE_PLAN
        ? "Whole plan"
        : (old?.sections.find((section) => section.id === section_id)?.title ?? section_id),
    text,
  }));
  const general = remarks.filter(({ sectionId }) => !sections.some(({ previousId }) => previousId === sectionId));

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
          {general.map(({ sectionId, title, text }) => (
            <blockquote
              key={`${sectionId}:${text}`}
              className="border-l-2 border-tint-strong px-4 py-1 whitespace-pre-wrap wrap-anywhere"
            >
              {askedBy} asked in version {base}, {title}: {text}
            </blockquote>
          ))}
        </section>
      )}
      <ReviewForm
        key={`${id}:${plan.version}`}
        threadId={id}
        plan={{ version: plan.version, sha256: plan.sha256 }}
        sections={sections}
        choice={choiceOf(thread)}
        noCredits={Boolean(thread.claude?.no_usage_credits)}
        // A flow that is waiting for this thread needs its work, so that one cannot go to another flow.
        flow={thread.project?.repository && !thread.recipe_run_id ? flowInWords(plan.spec) : null}
        before={old && { version: old.version, askedBy, remarks }}
      />
    </>
  );
}
