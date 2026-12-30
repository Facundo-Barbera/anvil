import { directory } from "@/lib/delegation/sources";
import { requireAccess } from "@/lib/session";
import { NewThread } from "./new-thread";

export default async function Threads({ searchParams }: PageProps<"/threads">) {
  await requireAccess("passkey");
  const [projects, { project }] = await Promise.all([directory.projects(), searchParams]);
  return <NewThread key={String(project)} projects={projects} asked={project === undefined ? undefined : String(project)} />;
}
