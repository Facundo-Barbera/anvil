import { directory, threads } from "@/lib/delegation/sources";
import { requireAccess } from "@/lib/session";
import { NewThread } from "./new-thread";

export default async function Threads({ searchParams }: PageProps<"/threads">) {
  const { id: ownerId } = await requireAccess("passkey");
  const [all, projects, query] = await Promise.all([threads.list(ownerId), directory.projects(), searchParams]);
  const wanted = query.project ?? (all.find(({ place }) => place === "current") ?? all[0])?.projectId;
  return <NewThread key={String(query.project)} projects={projects} firstProject={projects.find(({ id }) => id === wanted)?.id ?? ""} />;
}
