import { Button } from "@anvil/ui/button";
import { EmptyState } from "@anvil/ui/empty-state";
import { PageHeader } from "@anvil/ui/page-header";
import { Bot } from "lucide-react";
import Link from "next/link";
import { directory, threads } from "@/lib/delegation/sources";
import { listMachines } from "@/lib/machines/owner";
import { requireAccess } from "@/lib/session";
import { Attention } from "./attention";
import { Machines } from "./machines";
import { NewThread } from "./new-thread";
import { Refresh } from "./refresh";
import { Section } from "./section";
import { ThreadTable } from "./thread-table";

export default async function Threads() {
  await requireAccess("passkey");
  const [all, projects, { machines, spend }] = await Promise.all([
    threads.list(),
    directory.projects(),
    listMachines(),
  ]);

  if (!all.length) {
    return (
      <>
        <PageHeader title="Threads" />
        <EmptyState
          title="No threads yet"
          description="A thread is an agent working on its own machine. Start one here, or give a bot a token so it can start them for you."
        >
          <NewThread projects={projects} primary />
          <Button asChild>
            <Link href="/bots">
              <Bot aria-hidden />
              Set up a bot
            </Link>
          </Button>
        </EmptyState>
        <Machines threads={all} machines={machines} spend={spend} />
      </>
    );
  }
  return (
    <>
      <PageHeader title="Threads" status={<NewThread projects={projects} />} />
      <div className="grid items-start gap-8 *:min-w-0 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <Attention threads={all} />
        <Machines threads={all} machines={machines} spend={spend} />
      </div>
      <Section title="All threads">
        <ThreadTable threads={all} />
      </Section>
      <Refresh />
    </>
  );
}
