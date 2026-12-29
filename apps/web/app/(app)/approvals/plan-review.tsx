import { Button } from "@anvil/ui/button";
import { CopyText } from "@anvil/ui/copy-text";
import { DiffLegend } from "@anvil/ui/diff-view";
import { Notice } from "@anvil/ui/notice";
import { FileText, GitCompare, Pencil } from "lucide-react";
import Link from "next/link";
import { WHOLE_PLAN } from "@/lib/contracts/pr7";
import { threads } from "@/lib/delegation/sources";
import { comparePlans } from "@/lib/plans/compare";
import { readPlan } from "@/lib/plans/store";
import { readChangeRequest, type PlannedThread } from "@/lib/plans/threads";
import { serverClient } from "@/lib/supabase/server";
import { PlanStatus } from "../plans/plan-status";
import { When } from "../threads/when";
import { ReviewForm } from "./review-form";

type Props = { thread: PlannedThread; from?: string; linked?: string };

export async function PlanReview({ thread, from, linked }: Props) {
  const { id, latest_plan_version: latest } = thread;
  const client = await serverClient();
  const [plan, versions] = await Promise.all([readPlan(client, id, latest), threads.planVersions(id)]);
  if (!plan) throw new Error("The plan that waits for approval is missing");

  const written = versions.find(({ version }) => version === latest);
  const older = versions.map(({ version }) => version).filter((version) => version < latest);
  const base = from === undefined ? older[0] : older.find((version) => version === Number(from));
  const [old, request] = base
    ? await Promise.all([readPlan(client, id, base), readChangeRequest(id, base)])
    : [null, null];

  const sections = comparePlans(plan.spec, old?.spec);
  const count = (status: string) => sections.filter((section) => section.status === status).length;
  const askedBy = request?.actor_kind === "bot" ? (thread.client?.name ?? "A bot") : "You";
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
      <section className="grid gap-2">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h2 className="min-w-0 text-lg wrap-anywhere">{plan.spec.title}</h2>
          <div className="flex flex-wrap items-center gap-2">
            <PlanStatus thread={thread} />
            <Button asChild>
              <a href="#decision">
                <Pencil aria-hidden />
                Go to decision
              </a>
            </Button>
          </div>
        </div>
        <p className="text-sm text-muted-foreground">
          {thread.project?.name ?? "No project"}, created by{" "}
          {thread.client_id === null ? "you" : (thread.client?.name ?? "an unknown bot")}. Written by{" "}
          {written?.createdByName}, <When at={plan.created_at} />. <Link href={`/threads/${id}`}>Open thread</Link>
        </p>
        <p className="text-xs text-muted-foreground">
          sha256 <CopyText label="sha256" value={plan.sha256} />
        </p>
      </section>
      {linked !== undefined && Number(linked) !== latest && (
        <Notice kind="info" title={`This is version ${latest}, not the version in your link`}>
          <p>Only the latest version can be approved or sent back.</p>
        </Notice>
      )}
      <section className="grid gap-3">
        {older.length > 0 ? (
          <nav aria-label="Compare with" className="flex flex-wrap gap-1">
            {[0, ...older.toReversed()].map((version) => {
              const current = version === (base ?? 0);
              return (
                <Button key={version} asChild variant={current ? "default" : "outline"}>
                  <Link
                    href={`/approvals/${id}?from=${version}`}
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
        ) : (
          <p className="text-sm text-muted-foreground">
            This is the first version, so there is nothing to compare.
          </p>
        )}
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
            className="border-l-2 border-input px-3 py-2 whitespace-pre-wrap wrap-anywhere"
          >
            {askedBy} asked in version {base}, {title}: {text}
          </blockquote>
        ))}
      </section>
      <ReviewForm
        key={`${id}:${latest}`}
        threadId={id}
        plan={{ version: latest, sha256: plan.sha256 }}
        sections={sections}
        before={old && { version: old.version, askedBy, remarks }}
      />
    </>
  );
}
