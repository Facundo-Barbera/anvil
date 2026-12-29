import { PageHeader } from "@anvil/ui/page-header";
import { directory, threads } from "@/lib/delegation/sources";
import { listMachines } from "@/lib/machines/owner";
import { requireAccess } from "@/lib/session";
import { Attention } from "./attention";
import { Machines } from "./machines";
import { NewThread } from "./new-thread";
import { Refresh } from "./refresh";
import { Section } from "./section";
import { ThreadTable } from "./thread-table";

export const maxDuration = 60;

export default async function Threads() {
  const { id: ownerId } = await requireAccess("passkey");
  const [all, projects, { machines, spend }] = await Promise.all([
    threads.list(ownerId),
    directory.projects(),
    listMachines(ownerId),
  ]);

  const [last] = all;
  return (
    <>
      <PageHeader title="New thread" />
      <NewThread projects={projects} lastProject={projects.find(({ id }) => id === last?.projectId)?.id} />
      {all.length > 0 && (
        <>
          <div className="grid items-start gap-8 *:min-w-0 lg:grid-cols-[minmax(0,1fr)_22rem]">
            <Attention threads={all} />
            <Machines threads={all} machines={machines} spend={spend} />
          </div>
          <Section title="All threads">
            <ThreadTable threads={all} />
          </Section>
        </>
      )}
      <Refresh />
    </>
  );
}
