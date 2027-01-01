import "server-only";
import { z } from "zod";
import { adminClient } from "@anvil/server/supabase/admin";
import type { RecipeRun } from "@anvil/server/recipes/runs";
import { botLabel } from "@anvil/server/tokens/bot-name";

const planStates = ["draft", "waiting", "approved", "running", "finished"] as const;
export type PlanState = (typeof planStates)[number];

// What the address of the list asks for. A part that means nothing counts as left out, so an old link still opens it.
export const planView = z.object({
  search: z.string().trim().max(100).catch(""),
  // The id of a project, or none for the plans without one.
  project: z.union([z.literal(["all", "none"]), z.uuid()]).catch("all"),
  state: z.enum(["all", ...planStates]).catch("all"),
  // you, or the id of a bot.
  author: z.union([z.literal(["all", "you"]), z.uuid()]).catch("all"),
  // The last change of the plan: so many days ago at most, or in a month.
  updated: z.string().regex(/^(1|7|30|90|20\d\d-(0[1-9]|1[0-2]))$/).or(z.literal("any")).catch("any"),
  kept: z.enum(["current", "archived", "all"]).catch("current"),
  group: z.enum(["none", "project"]).catch("none"),
  sort: z.enum(["title", "project", "author", "state", "version", "updated"]).catch("updated"),
  order: z.enum(["up", "down"]).catch("down"),
  page: z.coerce.number().int().min(0).max(1_000_000).catch(0),
  size: z.coerce.number().pipe(z.literal([25, 50, 100])).catch(25),
});
export type PlanView = z.output<typeof planView>;

export type ListedPlan = {
  // Of its thread.
  id: string;
  title: string;
  project_id: string | null;
  project: string | null;
  author: string;
  author_name: string | null;
  version: number;
  state: PlanState;
  // How a finished plan ended, or that its thread asks something.
  detail: "reply" | "not_approved" | "stopped" | "done" | "failed" | "canceled" | null;
  // The run of its flow, or the run that its thread is a step of.
  run_id: string | null;
  run_title: string | null;
  run_state: RecipeRun["state"] | null;
  is_step: boolean;
  updated_at: string;
  archived_at: string | null;
};

type Listed = {
  plans: ListedPlan[];
  // The one it shows, which is an earlier one when there are fewer pages than that.
  page: number;
  // How many match, and how many plans there are at all.
  total: number;
  every: number;
  // How many that match are archived, also when those are left out.
  archived: number;
  since: string | null;
  states: Partial<Record<PlanState, number>>;
  // Every project with a plan, with how many of its plans match.
  projects: { id: string | null; name: string | null; plans: number }[];
  authors: { id: string; name: string | null }[];
};

const DAY = 86_400_000;

function datesOf(updated: string, now: number) {
  if (updated === "any") return {};
  if (!updated.includes("-")) return { from: new Date(now - Number(updated) * DAY).toISOString() };
  const [year, month] = updated.split("-").map(Number);
  return { from: new Date(Date.UTC(year, month - 1, 1)).toISOString(), to: new Date(Date.UTC(year, month, 1)).toISOString() };
}

const nameOf = (id: string, name: string | null) => (id === "you" ? "You" : name ? botLabel(name) : "An unknown bot");

// One page of the plans of an owner. All of it is one question to the database, however many plans there are.
export async function listPlans(ownerId: string, view: PlanView) {
  const at = Date.now();
  const { group, order, updated, ...rest } = view;
  const { data, error } = await adminClient().rpc(
    "list_plans",
    { p_owner: ownerId, p_view: JSON.stringify({ ...rest, ...datesOf(updated, at), group: group === "project", down: order === "down" }) },
    // As a read, so that it is asked again when the connection broke.
    { get: true },
  );
  if (error) throw new Error(`Plans could not be loaded: ${error.code}`);
  const { plans, authors, ...listed } = data as Listed;
  return {
    ...listed,
    at,
    plans: plans.map((plan) => ({ ...plan, author_name: nameOf(plan.author, plan.author_name) })),
    authors: authors.map(({ id, name }) => ({ id, name: nameOf(id, name) })),
  };
}

export type PlanList = Awaited<ReturnType<typeof listPlans>>;

export async function archivePlan(ownerId: string, threadId: string, archived: boolean) {
  const { error } = await adminClient().rpc("archive_plan", { p_owner: ownerId, p_thread_id: threadId, p_archived: archived });
  if (!error) return {};
  if (error.message === "invalid_state") return { error: "This plan is not finished any more, so it stays in the list." };
  if (error.message === "not_found") return { error: "This plan no longer exists." };
  console.error("A plan could not be archived", error.code);
  return { error: "The plan was not moved. Try again." };
}
