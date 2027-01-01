import "server-only";
import { chooseModel, type WantedModel } from "@anvil/protocol";
import { beginRecipe, describeRecipe, HELPERS, ScriptError, type Definition, type Outputs, type RecipeEvent } from "@anvil/recipes";
import { adminClient } from "@/lib/supabase/admin";
import { agentArgs, choiceArgs, choiceOfProject, wantsModel } from "@/lib/threads/choice";
import { call, RecipeError, type RecipeRun } from "./runs";

type Author = { client_id: string | null; created_at: string; client: { name: string } | null };
export type StoredRecipe = {
  id: string;
  name: string;
  // Null for one that every project can use.
  project_id: string | null;
  latest_version: number;
  latest: Author & { definition: Definition };
};
type Row = Omit<StoredRecipe, "latest"> & { latest: Author & { definition: string } };
export type StoredVersion = Author & { recipe_id: string; version: number; source: string; definition: Definition; helpers: { source: string } };

const AUTHOR = "client_id, created_at, client:clients(name)";
// The definition is asked for as text, because the API passes what it embeds through jsonb, which would lose the order of
// the inputs and steps.
const RECIPE = `id, name, project_id, latest_version, latest:recipe_versions!recipes_latest(${AUTHOR}, definition::text)`;

const parsed = ({ latest, ...recipe }: Row): StoredRecipe => ({ ...recipe, latest: { ...latest, definition: JSON.parse(latest.definition) as Definition } });

const live = (ownerId: string) => adminClient().from("recipes").select(RECIPE).eq("owner_id", ownerId).is("hidden", false).is("deleted_at", null).order("name");

export async function recipesOf(ownerId: string) {
  const { data, error } = await live(ownerId).returns<Row[]>();
  if (error) throw new Error(`Loading the recipes failed: ${error.code}`);
  return data.map(parsed);
}

// What a project can use. Its own recipe wins over a general one with the same name.
export const usableIn = (recipes: StoredRecipe[], projectId: string) =>
  recipes.filter(
    (recipe) => recipe.project_id === projectId || (!recipe.project_id && !recipes.some(({ name, project_id }) => name === recipe.name && project_id === projectId)),
  );

type Named = { ownerId: string; projectId: string | null; name: string };

// With a project, what that name means there. Without one, the general recipe.
export async function findRecipe({ ownerId, projectId, name }: Named) {
  const { data, error } = await live(ownerId)
    .eq("name", name)
    .or(projectId ? `project_id.is.null,project_id.eq.${projectId}` : "project_id.is.null")
    .returns<Row[]>();
  if (error) throw new Error(`Loading the recipe failed: ${error.code}`);
  const found = data.find(({ project_id }) => project_id === projectId) ?? data[0];
  if (!found) throw new RecipeError("not_found", `There is no recipe named ${name} ${projectId ? "for this project" : "for every project"}. list_recipes shows them.`);
  return parsed(found);
}

export async function versionOf(recipeId: string, version: number) {
  const { data, error } = await adminClient()
    .from("recipe_versions")
    .select(`recipe_id, version, source, definition, helpers:recipe_helpers(source), ${AUTHOR}`)
    .eq("recipe_id", recipeId)
    .eq("version", version)
    .maybeSingle<StoredVersion>();
  if (error) throw new Error(`Loading the version of a recipe failed: ${error.code}`);
  if (!data) throw new RecipeError("not_found", `There is no version ${version} of this recipe.`);
  return data;
}

export async function versionsOf(recipeId: string) {
  const { data, error } = await adminClient()
    .from("recipe_versions")
    .select(`version, ${AUTHOR}`)
    .eq("recipe_id", recipeId)
    .order("version", { ascending: false })
    .returns<(Author & { version: number })[]>();
  if (error) throw new Error(`Loading the versions of a recipe failed: ${error.code}`);
  return data;
}

type Declared = Pick<Definition, "title" | "steps" | "jobs">;
// A version never changes, so each one is asked for once.
const declared = new Map<string, Declared>();
const keyOf = ({ recipe_id, version }: { recipe_id: string | null; version: number }) => `${recipe_id} ${version}`;

// What the exact versions of these runs declare. Open pages ask for the runs again and again, and not for this.
export async function declaredBy(runs: Pick<RecipeRun, "recipe_id" | "version">[]) {
  const missing = runs.filter((run) => run.recipe_id && !declared.has(keyOf(run)));
  if (missing.length) {
    const { data, error } = await adminClient()
      .from("recipe_versions")
      .select("recipe_id, version, title:definition->>title, steps:definition->steps, jobs:definition->jobs")
      .in("recipe_id", [...new Set(missing.map(({ recipe_id }) => recipe_id))])
      .in("version", [...new Set(missing.map(({ version }) => version))])
      .returns<(Declared & { recipe_id: string; version: number })[]>();
    if (error) throw new Error(`Loading what the runs declare failed: ${error.code}`);
    for (const { title, steps, jobs, ...version } of data) declared.set(keyOf(version), { title, steps, jobs });
  }
  return (run: Pick<RecipeRun, "recipe_id" | "version">) => declared.get(keyOf(run));
}

// A mistake of a script is for whoever wrote it, and everything else is one of anvil.
async function said<T>(work: Promise<T>) {
  try {
    return await work;
  } catch (error) {
    if (error instanceof ScriptError) throw new RecipeError("invalid_input", error.message);
    throw error;
  }
}

// What a script declares, without storing it.
export const describe = (source: string) => said(describeRecipe({ source, helpers: HELPERS }));

// The version that the next save under this name gets. A deleted recipe goes on where it was.
export async function nextVersionOf({ ownerId, projectId, name }: Named & { projectId: string }) {
  const { data, error } = await adminClient()
    .from("recipes")
    .select("latest_version")
    .eq("owner_id", ownerId)
    .eq("project_id", projectId)
    .eq("name", name)
    .maybeSingle<Pick<StoredRecipe, "latest_version">>();
  if (error) throw new Error(`Loading the version of a recipe failed: ${error.code}`);
  return (data?.latest_version ?? 0) + 1;
}

type Saving = Named & { baseVersion: number | null; source: string; clientId: string | null };

export async function saveRecipe({ ownerId, projectId, name, baseVersion, source, clientId }: Saving) {
  const definition = await describe(source);
  const { recipe_id, version } = await call<{ recipe_id: string; version: number }>("save_recipe", {
    p_owner_id: ownerId, p_project_id: projectId, p_name: name, p_base_version: baseVersion, p_source: source, p_helpers: HELPERS,
    p_definition: definition, p_client_id: clientId,
  });
  return { id: recipe_id, version, definition };
}

export const deleteRecipe = (recipeId: string) => call<void>("delete_recipe", { p_recipe_id: recipeId });

type Starting = {
  clientId: string | null;
  projectId: string;
  recipe: { id: string; name: string };
  version: number;
  inputs: Outputs;
  event?: RecipeEvent;
  // For all its threads, instead of the account of the project.
  claudeAccountId?: string | null;
  wanted?: WantedModel;
  // For its threads that name none.
  agent?: Parameters<typeof agentArgs>[0];
  // Whether its bot wants to be woken when it finishes. A repeat with the same key keeps what the first one stored.
  follow: boolean;
  idempotencyKey?: string;
};

async function defaultsOf(projectId: string, recipe: string) {
  const { data, error } = await adminClient()
    .from("recipe_activations")
    .select("inputs")
    .eq("project_id", projectId)
    .eq("recipe", recipe)
    .maybeSingle<{ inputs: Outputs }>();
  if (error) throw new Error(`Loading the activation failed: ${error.code}`);
  return data?.inputs ?? {};
}

async function begin({ source, helpers }: StoredVersion, inputs: Outputs) {
  const begun = await said(beginRecipe({ source, helpers: helpers.source }, inputs));
  if (!begun.problems.length) return begun;
  throw new RecipeError("invalid_input", begun.problems.map(({ input, message }) => `inputs.${input}: ${message}`).join("\n"), null, begun.problems);
}

export async function startRun({ clientId, projectId, recipe, version, inputs, event, claudeAccountId, wanted = {}, agent = {}, follow, idempotencyKey }: Starting) {
  const [stored, defaults] = await Promise.all([versionOf(recipe.id, version), defaultsOf(projectId, recipe.name)]);
  const begun = await begin(stored, { ...defaults, ...inputs });
  const choice = wantsModel(wanted) ? chooseModel(await choiceOfProject(adminClient(), projectId), wanted) : null;
  return call<RecipeRun>("start_recipe_version", {
    p_client_id: clientId,
    p_project_id: projectId,
    p_recipe_id: recipe.id,
    p_version: version,
    p_inputs: begun.inputs,
    p_asked: begun.asked,
    p_event: event ?? null,
    p_idempotency_key: idempotencyKey ?? null,
    p_claude_account_id: claudeAccountId ?? null,
    p_follow: follow,
    ...choiceArgs(choice),
    ...agentArgs(agent),
  });
}

// Stores default inputs, and lets a recipe that says so start after another one. Nobody is there to fill in what that
// one needs, so its defaults have to be enough.
export async function setActive({ ownerId, projectId, name }: Named & { projectId: string }, active: boolean, inputs: Outputs) {
  const table = adminClient().from("recipe_activations");
  if (active) {
    const { id, latest_version, latest } = await findRecipe({ ownerId, projectId, name });
    if (latest.definition.on) await begin(await versionOf(id, latest_version), inputs);
  }
  const { error } = active
    ? await table.upsert({ project_id: projectId, recipe: name, inputs })
    : await table.delete().eq("project_id", projectId).eq("recipe", name);
  if (error) throw new Error(`Changing the activation failed: ${error.code}`);
}
