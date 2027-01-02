import { PageHeader } from "@anvil/ui/page-header";
import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { mockupAddress } from "@/lib/mockups";
import { requireAccess } from "@/lib/session";
import { listMockups, readMockup } from "@anvil/server/mockups/store";
import { SavedBy } from "../saved-by";
import { MockupViewer } from "./mockup-viewer";

export const metadata: Metadata = { title: "Mockup - anvil" };

export default async function Mockup({ params, searchParams }: PageProps<"/mockups/[id]">) {
  const owner = await requireAccess("passkey");
  const [{ id }, { version: requested, view }] = await Promise.all([params, searchParams]);
  const scope = { ownerId: owner.id, projectIds: null };
  const mockup = z.uuid().safeParse(id).success ? await readMockup(scope, { id }) : null;
  const shown = mockup?.versions.find(({ version }) => version === (requested === undefined ? mockup.latest_version : Number(requested)));
  if (!mockup || !shown) notFound();
  const { project, plan, proposal_group: group } = mockup;
  const proposals = group ? (await listMockups(scope, { projectId: project.id })).filter(({ proposal_group }) => proposal_group === group) : [];

  return (
    <>
      <PageHeader
        title={mockup.title}
        back={
          <Link href={`/mockups?project=${project.id}`} className="target inline-flex items-center gap-2 text-sm">
            <ArrowLeft aria-hidden className="size-4" />
            Mockups of {project.name}
          </Link>
        }
      />
      <div className="grid gap-1 text-sm wrap-anywhere">
        {mockup.description && <p className="max-w-[72ch]">{mockup.description}</p>}
        <p className="text-muted-foreground">
          <SavedBy version={shown} />.{shown.note && ` ${shown.note}`}{" "}
          {shown.thread_id && (
            <Link href={`/threads/${shown.thread_id}`} prefetch={false} className="target">
              Its thread
            </Link>
          )}{" "}
          {plan && (
            <Link href={`/plans/${plan.id}`} prefetch={false} className="target">
              Plan: {plan.title}
            </Link>
          )}
        </p>
      </div>
      <MockupViewer
        key={mockup.id}
        mockup={{ id: mockup.id, title: mockup.title, latest: mockup.latest_version }}
        shown={{ id: shown.id, version: shown.version, src: mockupAddress(shown) }}
        versions={mockup.versions.map(({ version }) => version).toReversed()}
        proposals={proposals.map(({ id: one, title }) => ({ id: one, title })).toSorted((a, b) => a.title.localeCompare(b.title))}
        view={view === "phone" ? "phone" : "desktop"}
      />
    </>
  );
}
