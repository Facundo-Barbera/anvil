import { Button } from "@anvil/ui/button";
import { Card, CardTitle } from "@anvil/ui/card";
import { EmptyState } from "@anvil/ui/empty-state";
import { PageHeader } from "@anvil/ui/page-header";
import { FilterX, Layers } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { mockupAddress } from "@/lib/mockups";
import { requireAccess } from "@/lib/session";
import { listMockups } from "@anvil/server/mockups/store";
import { Revalidate } from "../revalidate";
import { MockupFrame } from "./mockup-frame";
import { ProjectFilter } from "./project-filter";
import { SavedBy } from "./saved-by";

export const metadata: Metadata = { title: "Mockups - anvil" };

const now = () => Date.now();

// The mockups of every project, or those of one project or one plan.
export default async function Mockups({ searchParams }: PageProps<"/mockups">) {
  const { id } = await requireAccess("passkey");
  const { project, plan } = await searchParams;
  const all = await listMockups({ ownerId: id, projectIds: null });
  const projects = [...new Map(all.map((mockup) => [mockup.project.id, mockup.project])).values()].toSorted((a, b) => a.name.localeCompare(b.name));
  const shown = all.filter((mockup) => (!project || mockup.project.id === project) && (!plan || mockup.plan?.id === plan));
  // Proposals for the same question stand together. The others of a project come after them.
  const groups = projects.flatMap(({ id: projectId, name }) => {
    const ofProject = Map.groupBy(shown.filter((mockup) => mockup.project.id === projectId), ({ proposal_group }) => proposal_group);
    return [...ofProject].toSorted(([a], [b]) => Number(a === null) - Number(b === null)).map(([group, mockups]) => ({ key: `${projectId}/${group}`, name, group, mockups }));
  });

  return (
    <>
      <PageHeader title="Mockups" />
      <Revalidate at={now()} />
      {all.length > 0 && (
        <div role="search" aria-label="Mockups" className="flex flex-wrap items-center gap-2">
          <ProjectFilter projects={projects} chosen={project?.toString() ?? "all"} />
          {plan && (
            <>
              <span className="text-sm text-muted-foreground">Only those of the plan {shown[0]?.plan?.title}</span>
              <Button asChild variant="ghost">
                <Link href="/mockups">
                  <FilterX aria-hidden />
                  Show all
                </Link>
              </Button>
            </>
          )}
        </div>
      )}
      {shown.length === 0 && (
        <EmptyState
          title={all.length ? "No mockup matches" : "No mockups yet"}
          description="Ask a thread or a bot for a mockup of a screen in any of your projects. It saves one with save_mockup, and each new version shows here."
        />
      )}
      {groups.map(({ key, name, group, mockups }) => (
        <section key={key} aria-label={`${name}, ${group ?? "other mockups"}`} className="grid gap-3">
          <h2 className="wrap-anywhere">
            {group ?? "Other mockups"} <span className="font-normal text-muted-foreground">in {name}</span>
          </h2>
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {mockups.map((mockup) => (
              <li key={mockup.id} className="grid min-w-0">
                <Card className="content-start">
                  <MockupFrame key={mockup.latest.id} still src={mockupAddress(mockup.latest)} title={`Picture of ${mockup.title}`} view="desktop" />
                  <CardTitle>
                    <Link href={`/mockups/${mockup.id}`} prefetch={false} className="target">
                      {mockup.title}
                    </Link>
                  </CardTitle>
                  {mockup.description && <p className="line-clamp-3 text-sm wrap-anywhere text-muted-foreground">{mockup.description}</p>}
                  <p className="text-sm text-muted-foreground">
                    <SavedBy version={mockup.latest} />
                  </p>
                  {mockup.plan && (
                    <Link href={`/plans/${mockup.plan.id}`} prefetch={false} className="target inline-flex items-start gap-1.5 text-sm">
                      <Layers aria-hidden className="mt-0.5 size-4 shrink-0" />
                      <span className="line-clamp-2 underline underline-offset-2">Plan: {mockup.plan.title}</span>
                    </Link>
                  )}
                </Card>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
