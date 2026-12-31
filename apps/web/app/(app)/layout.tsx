import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { directory, threads } from "@/lib/delegation/sources";
import { threadsMark } from "@/lib/look";
import { requireAccess } from "@/lib/session";
import { Shell } from "./shell";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const { id } = await requireAccess("passkey");
  // The mark of the list has to be read before it, see lib/look.ts.
  const [[mark, list], projects, jar] = await Promise.all([threadsMark(id).then(async (mark) => [mark, await threads.list(id)] as const), directory.projects(), cookies()]);
  return (
    // Written by sidebar-state.ts. The first picture of the page has to know it already.
    <Shell collapsed={jar.get("sidebar")?.value === "collapsed"} threads={list} mark={mark} projects={projects.map(({ id, name }) => ({ id, name }))}>
      {children}
    </Shell>
  );
}
