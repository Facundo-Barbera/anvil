import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { directory, threads } from "@/lib/delegation/sources";
import { requireAccess } from "@/lib/session";
import { Shell } from "./shell";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const { id } = await requireAccess("passkey");
  const [{ mark, list }, projects, jar] = await Promise.all([threads.list(id), directory.projects(), cookies()]);
  return (
    // Written by sidebar-state.ts. The first picture of the page has to know it already.
    <Shell collapsed={jar.get("sidebar")?.value === "collapsed"} threads={list} mark={mark} projects={projects.map(({ id, name }) => ({ id, name }))}>
      {children}
    </Shell>
  );
}
