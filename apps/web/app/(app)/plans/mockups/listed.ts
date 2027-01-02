import "server-only";
import { readPlan } from "@anvil/server/plans/store";
import { readPlannedThread } from "@anvil/server/plans/threads";
import type { PlanView } from "@/lib/plans/list";
import { looks } from "./looks";

// The plan of the flows, which the mockups belong to: the one of the owner and the one of the test account.
const PLANS = ["thr_aa4a31181f504b7ca24b490c04df1287", "thr_2a5c4619589c798fbc9e4bd9bb073c1e"];

const pages = [
  ...Object.entries(looks).map(([look, { title }]) => ({ href: `/plans/mockups/${look}`, title: `Mockup: ${title}`, kind: "Mockup" as const })),
  { href: "/plans/mockups/graph-references", title: "References: how others show loops", kind: "References" as const },
];

export type ListedMockup = (typeof pages)[number] & { plan: { id: string; title: string }; project: string | null };

// The mockups as rows of the list of plans, on its first page, for whoever has that plan. They go away after the choice.
export async function listMockups(ownerId: string, view: PlanView): Promise<ListedMockup[]> {
  if (view.page || view.state !== "all" || view.author !== "all" || view.updated !== "any" || view.kept === "archived") return [];
  const thread = (await Promise.all(PLANS.map((id) => readPlannedThread(ownerId, id)))).find((found) => found !== null);
  const plan = thread && (await readPlan(thread.id));
  if (!plan || (view.project !== "all" && view.project !== (thread.project?.id ?? "none"))) return [];
  const { title } = plan.spec;
  const has = (text: string) => text.toLowerCase().includes(view.search.toLowerCase());
  return pages.filter((page) => has(page.title) || has(title)).map((page) => ({ ...page, plan: { id: thread.id, title }, project: thread.project?.name ?? null }));
}
