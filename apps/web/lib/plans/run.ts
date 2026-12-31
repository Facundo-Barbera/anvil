import "server-only";
import { chooseModel, type WantedModel } from "@anvil/protocol";
import { connection } from "@/lib/router/server";
import { recipesChanged } from "@/lib/recipes/advance";
import { RecipeError } from "@/lib/recipes/runs";
import { recipesOf, saveRecipe, startRun, type StoredRecipe } from "@/lib/recipes/stored";
import type { Owner } from "@/lib/session";
import { adminClient } from "@/lib/supabase/admin";
import { choiceOf } from "@/lib/threads/choice";
import { flowName, flowSource } from "./flow";
import { readPlan } from "./store";
import { listPlannedThreads, readApproval } from "./threads";

const RULES = ["AGENTS.md", "CLAUDE.md"];

// The first file with rules at the root of the repository.
async function rulesOf(repository: string) {
  const repositories = connection()?.repositories;
  if (!repositories) return null;
  const files = (await repositories.read(repository, "/contents")) as { name: string; type: string }[];
  const name = RULES.find((rule) => files.some((file) => file.name === rule && file.type === "file"));
  if (!name) return null;
  const { content } = (await repositories.read(repository, `/contents/${name}`)) as { content: string };
  return Buffer.from(content, "base64").toString("utf8").trim();
}

const planOf = ({ latest }: StoredRecipe) => latest.definition.inputs.plan?.default as { thread_id?: string; version?: number } | undefined;

type PlanVersion = { threadId: string; version: number };

// What the thread of a plan answers when a flow does the work.
export const HANDED_OVER = "The plan was approved and runs as a flow, so this thread has nothing left to do. Its page in Plans has the run.";

// The bot that starts it, whose write access then counts. Without one it is the owner.
type Starter = { clientId?: string; idempotencyKey?: string };

// The recipe of an approved plan, ready to be stored and started. One that was already made from this version is used as
// it is now, so an edit of it is never written over. A newer version of the plan is a newer version of the recipe.
export async function prepareFlow(
  owner: Pick<Owner, "id">,
  { threadId, version, note, wanted: asked = {}, clientId, idempotencyKey }: PlanVersion & Starter & { note?: string; wanted?: WantedModel },
) {
  const thread = (await listPlannedThreads(owner.id)).find(({ id }) => id === threadId);
  const plan = await readPlan(adminClient(), threadId, version);
  if (!thread || !plan) throw new RecipeError("not_found", "There is no such plan.");
  const { project } = thread;
  if (!project?.repository) throw new RecipeError("invalid_input", "The project of this plan has no repository, so a flow has nowhere to work.");

  // Without another choice it works with the one of the thread, which is what was chosen when the plan was approved.
  const choice = chooseModel(choiceOf(thread), asked);
  const recipes = (await recipesOf(owner.id)).filter(({ project_id }) => project_id === project.id);
  const mine = recipes.find((recipe) => planOf(recipe)?.thread_id === threadId);
  const start = async (recipe: { id: string; name: string }, latest: number) => {
    const run = await startRun({ clientId: clientId ?? null, idempotencyKey, projectId: project.id, recipe, version: latest, inputs: { plan: { thread_id: threadId, version } }, wanted: choice });
    recipesChanged();
    return run.id;
  };
  if (mine && planOf(mine)?.version === version) return () => start(mine, mine.latest_version);

  const source = flowSource({
    threadId, version, spec: plan.spec,
    note: note ?? (await readApproval(threadId))?.note ?? null,
    rules: await rulesOf(project.repository),
    toDefaultBranch: project.deliver_to_default,
  });
  const wanted = flowName(plan.spec);
  // Another plan can have the same title.
  const name = mine?.name ?? (recipes.some((recipe) => recipe.name === wanted) ? `${wanted}-${threadId.slice(4, 12)}` : wanted);
  return async () => {
    const saved = await saveRecipe({ ownerId: owner.id, projectId: project.id, name, baseVersion: mine?.latest_version ?? null, source, clientId: clientId ?? null });
    return start({ id: saved.id, name }, saved.version);
  };
}

// The runs of the flow of a plan, the newest first.
export async function runsOfPlan(ownerId: string, threadId: string) {
  const { data, error } = await adminClient()
    .from("recipe_runs")
    .select("id, created_at")
    .eq("owner_id", ownerId)
    .eq("inputs->plan->>thread_id", threadId)
    .order("created_at", { ascending: false })
    .returns<{ id: string; created_at: string }[]>();
  if (error) throw new Error(`The runs of the plan could not be loaded: ${error.code}`);
  return data;
}
