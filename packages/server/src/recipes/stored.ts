import "server-only";
import { row, rows } from "../database/client";
import { nothing, sql } from "../database/sql";
import { chooseModel, type WantedModel } from "@anvil/protocol";
import { beginRecipe, describeRecipe, HELPERS, ScriptError, type Definition, type Outputs, type RecipeEvent } from "@anvil/recipes";
import { choiceArgs, wantsModel } from "../threads/choice";
import { choiceOfProject } from "../threads/stored-choice";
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
export type StoredVersion = Author & { recipe_id: string; version: number; source: string; definition: Definition; helpers: { source: string } };

const AUTHOR = sql`v.client_id, v.created_at, case when c.id is not null then json_build_object('name', c.name) end as client`;

const live = (ownerId: string, more = nothing) =>
  rows<StoredRecipe>("Loading the recipes", sql`
    select r.id, r.name, r.project_id, r.latest_version,
      (select row_to_json(l) from (select ${AUTHOR}, v.definition) l) as latest
    from recipes r
    join recipe_versions v on v.recipe_id = r.id and v.version = r.latest_version
    left join clients c on c.id = v.client_id
    where r.owner_id = ${ownerId} and not hidden(r) and r.deleted_at is null ${more} order by r.name`);

export const recipesOf = (ownerId: string) => live(ownerId);

// What a project can use. Its own recipe wins over a general one with the same name.
export const usableIn = (recipes: StoredRecipe[], projectId: string) =>
  recipes.filter(
    (recipe) => recipe.project_id === projectId || (!recipe.project_id && !recipes.some(({ name, project_id }) => name === recipe.name && project_id === projectId)),
  );

type Named = { ownerId: string; projectId: string | null; name: string };

// With a project, what that name means there. Without one, the general recipe.
export async function findRecipe({ ownerId, projectId, name }: Named) {
  const named = await live(ownerId, sql`and r.name = ${name} and (r.project_id is null ${projectId ? sql`or r.project_id = ${projectId}` : nothing})`);
  const found = named.find(({ project_id }) => project_id === projectId) ?? named[0];
  if (!found) throw new RecipeError("not_found", `There is no recipe named ${name} ${projectId ? "for this project" : "for every project"}. list_recipes shows them.`);
  return found;
}

export async function versionOf(recipeId: string, version: number) {
  const found = await row<StoredVersion>("Loading the version of a recipe", sql`
    select v.recipe_id, v.version, v.source, v.definition, json_build_object('source', h.source) as helpers, ${AUTHOR}
    from recipe_versions v
    join recipe_helpers h on h.sha256 = v.helpers_sha256
    left join clients c on c.id = v.client_id
    where v.recipe_id = ${recipeId} and v.version = ${version}`);
  if (!found) throw new RecipeError("not_found", `There is no version ${version} of this recipe.`);
  return found;
}

export const versionsOf = (recipeId: string) =>
  rows<Author & { version: number }>("Loading the versions of a recipe", sql`
    select v.version, ${AUTHOR} from recipe_versions v left join clients c on c.id = v.client_id where v.recipe_id = ${recipeId} order by v.version desc`);

type Declared = Pick<Definition, "title" | "steps" | "jobs">;
// A version never changes, so each one is asked for once.
const declared = new Map<string, Declared>();
const keyOf = ({ recipe_id, version }: { recipe_id: string | null; version: number }) => `${recipe_id} ${version}`;

// What the exact versions of these runs declare. Open pages ask for the runs again and again, and not for this.
export async function declaredBy(runs: Pick<RecipeRun, "recipe_id" | "version">[]) {
  const missing = runs.filter((run) => run.recipe_id && !declared.has(keyOf(run)));
  if (missing.length) {
    const found = await rows<Declared & { recipe_id: string; version: number }>("Loading what the runs declare", sql`
      select recipe_id, version, definition->>'title' as title, definition->'steps' as steps, definition->'jobs' as jobs from recipe_versions
      where recipe_id = any(${[...new Set(missing.map(({ recipe_id }) => recipe_id))]}) and version = any(${[...new Set(missing.map(({ version }) => version))]})`);
    for (const { title, steps, jobs, ...version } of found) declared.set(keyOf(version), { title, steps, jobs });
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
  const known = await row<Pick<StoredRecipe, "latest_version">>("Loading the version of a recipe", sql`
    select latest_version from recipes where owner_id = ${ownerId} and project_id = ${projectId} and name = ${name}`);
  return (known?.latest_version ?? 0) + 1;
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
  // Whether its bot wants to be woken when it finishes. A repeat with the same key keeps what the first one stored.
  follow: boolean;
  idempotencyKey?: string;
};

async function defaultsOf(projectId: string, recipe: string) {
  const active = await row<{ inputs: Outputs }>("Loading the activation", sql`select inputs from recipe_activations where project_id = ${projectId} and recipe = ${recipe}`);
  return active?.inputs ?? {};
}

async function begin({ source, helpers }: StoredVersion, inputs: Outputs) {
  const begun = await said(beginRecipe({ source, helpers: helpers.source }, inputs));
  if (!begun.problems.length) return begun;
  throw new RecipeError("invalid_input", begun.problems.map(({ input, message }) => `inputs.${input}: ${message}`).join("\n"), null, begun.problems);
}

export async function startRun({ clientId, projectId, recipe, version, inputs, event, claudeAccountId, wanted = {}, follow, idempotencyKey }: Starting) {
  const [stored, defaults] = await Promise.all([versionOf(recipe.id, version), defaultsOf(projectId, recipe.name)]);
  const begun = await begin(stored, { ...defaults, ...inputs });
  const choice = wantsModel(wanted) ? chooseModel(await choiceOfProject(projectId), wanted) : null;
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
  });
}

// Stores default inputs, and lets a recipe that says so start after another one. Nobody is there to fill in what that
// one needs, so its defaults have to be enough.
export async function setActive({ ownerId, projectId, name }: Named & { projectId: string }, active: boolean, inputs: Outputs) {
  if (active) {
    const { id, latest_version, latest } = await findRecipe({ ownerId, projectId, name });
    if (latest.definition.on) await begin(await versionOf(id, latest_version), inputs);
  }
  await rows("Changing the activation", active
    ? sql`insert into recipe_activations (project_id, recipe, inputs) values (${projectId}, ${name}, ${JSON.stringify(inputs)})
        on conflict (project_id, recipe) do update set inputs = excluded.inputs`
    : sql`delete from recipe_activations where project_id = ${projectId} and recipe = ${name}`);
}
