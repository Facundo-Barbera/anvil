import { PageHeader } from "@anvil/ui/page-header";
import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { directory } from "@/lib/delegation/sources";
import { requireAccess } from "@/lib/session";
import { PlanEditor } from "../plan-editor";

export const metadata: Metadata = { title: "New plan - anvil" };

export default async function NewPlan() {
  await requireAccess("passkey");
  const projects = await directory.projects();
  return (
    <>
      <PageHeader
        title="New plan"
        back={
          <Link href="/plans" className="target inline-flex items-center gap-2 text-sm">
            <ArrowLeft aria-hidden className="size-4" />
            All plans
          </Link>
        }
      />
      <PlanEditor projects={projects.map(({ id, name }) => ({ id, name }))} />
    </>
  );
}
