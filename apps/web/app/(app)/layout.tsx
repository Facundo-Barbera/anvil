import type { ReactNode } from "react";
import { directory, threads } from "@/lib/delegation/sources";
import { requireAccess } from "@/lib/session";
import { Shell } from "./shell";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const { id } = await requireAccess("passkey");
  const [list, projects] = await Promise.all([threads.list(id), directory.projects()]);
  return (
    <Shell threads={list} projects={projects.map(({ id, name }) => ({ id, name }))}>
      {children}
    </Shell>
  );
}
