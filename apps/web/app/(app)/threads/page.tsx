import { PageHeader } from "@anvil/ui/page-header";
import { directory, threads } from "@/lib/delegation/sources";
import { requireAccess } from "@/lib/session";
import { ThreadList } from "../thread-list";
import { NewThread } from "./new-thread";

export const maxDuration = 60;

export default async function Threads({ searchParams }: PageProps<"/threads">) {
  const { id: ownerId } = await requireAccess("passkey");
  const [all, projects, query] = await Promise.all([threads.list(ownerId), directory.projects(), searchParams]);
  const wanted = query.project ?? all[0]?.projectId;
  return (
    <div className="mx-auto grid w-full max-w-192 gap-6 *:min-w-0 md:pt-[20dvh]">
      <PageHeader title="New thread" />
      <NewThread key={String(query.project)} projects={projects} firstProject={projects.find(({ id }) => id === wanted)?.id ?? ""} />
      <section aria-label="Your threads" className="grid gap-3 md:hidden">
        <ThreadList threads={all} />
      </section>
    </div>
  );
}
