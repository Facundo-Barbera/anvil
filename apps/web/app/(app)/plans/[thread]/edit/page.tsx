import { PageHeader } from "@anvil/ui/page-header";
import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { threads } from "@/lib/delegation/sources";
import { readPlan } from "@anvil/server/plans/store";
import { requireAccess } from "@/lib/session";
import { readPlannedThread } from "@anvil/server/plans/threads";
import { formOf } from "../../form";
import { PlanEditor } from "../../plan-editor";

export const metadata: Metadata = { title: "Edit plan - anvil" };

// It begins with the latest version, or with an older one, and always becomes the next one.
export default async function EditPlan({ params, searchParams }: PageProps<"/plans/[thread]/edit">) {
  const owner = await requireAccess("passkey");
  const [{ thread: id }, { version }] = await Promise.all([params, searchParams]);
  if (!(await readPlannedThread(owner.id, id))) notFound();
  const versions = await threads.planVersions(id);
  const from = version === undefined ? versions[0] : versions.find((item) => item.version === Number(version));
  const plan = from && (await readPlan(id, from.version));
  // One without a type was never a plan, see lib/plans/threads.ts.
  if (!from || !plan?.spec.plan_type) notFound();
  const latest = versions[0].version;
  return (
    <>
      <PageHeader
        title={`Edit: ${plan.spec.title}`}
        back={
          <Link href={`/plans/${id}`} className="target inline-flex items-center gap-2 text-sm">
            <ArrowLeft aria-hidden className="size-4" />
            Back to the plan
          </Link>
        }
      />
      <p className="text-sm text-muted-foreground">
        From version {plan.version}, written by {from.createdByName}. It becomes version {latest + 1}.
      </p>
      <PlanEditor key={`${id} ${plan.version}`} plan={{ id, version: plan.version, latest, form: formOf(plan.spec) }} />
    </>
  );
}
