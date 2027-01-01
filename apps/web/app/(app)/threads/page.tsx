import { agentsOf } from "@/lib/claude/accounts";
import { directory } from "@/lib/delegation/sources";
import { requireAccess } from "@/lib/session";
import { NewThread } from "./new-thread";

export default async function Threads({ searchParams }: PageProps<"/threads">) {
  const { id } = await requireAccess("passkey");
  const [projects, working, { project }] = await Promise.all([directory.projects(), agentsOf(id), searchParams]);
  return <NewThread key={String(project)} projects={projects} {...working} asked={project === undefined ? undefined : String(project)} />;
}
