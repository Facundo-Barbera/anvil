import "server-only";
import { rows } from "../database/client";
import { nothing, sql, type Sql } from "../database/sql";
import { ModelChoiceError, readChoice, type StoredChoice, type WantedModel } from "@anvil/protocol";
import type { Outputs } from "@anvil/recipes";
import { wake } from "../later";
import { activeRecipes, answerWait, call, listedRecordsOf, RecipeError, recordsOf, stepId, type RecipeRecord, type RecipeRun } from "../recipes/runs";
import { relaunchStep } from "../recipes/relaunch";
import { deleteRecipe, findRecipe, recipesOf, saveRecipe, setActive, startRun, usableIn, versionOf, versionsOf } from "../recipes/stored";
import type { BotIdentity } from "../tokens/authenticate";
import { readAccount, type NamedAccount } from "./accounts";
import { ToolError } from "./errors";
import { runUrl, threadUrl } from "./links";
import { needsEveryProject, reaches } from "./scope";
import { findProject } from "./threads";

type Listed = Shown & RecipeRun;
type Shown = StoredChoice & Pick<RecipeRun, "id" | "recipe" | "version" | "state" | "state_version" | "outputs" | "failure" | "follow"> & { project: { name: string }; claude_account: { name: string } | null };

async function translated<T>(work: Promise<T>, runId?: string): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof ModelChoiceError) throw new ToolError("invalid_input", error.message);
    if (error instanceof RecipeError) {
      throw new ToolError(error.code, error.message, error.code === "owner_decides" && runId ? { reviewUrl: runUrl(runId) } : {});
    }
    throw error;
  }
}

function present(run: Shown, records: RecipeRecord[]) {
  return {
    recipe_run_id: run.id,
    recipe: run.recipe,
    version: run.version,
    project: run.project.name,
    state: run.state,
    state_version: run.state_version,
    outputs: run.outputs,
    failure: run.failure,
    claude_account: run.agent === "opencode" ? null : (run.claude_account?.name ?? null),
    opencode_account: run.agent === "opencode" ? (run.claude_account?.name ?? null) : null,
    model: readChoice(run),
    follow: run.follow,
    waits: records.flatMap((record) => {
      const { options } = record;
      if (record.state !== "pending" || !("ask" in options)) return [];
      return [
        {
          wait: stepId(record),
          ask: options.ask,
          for: options.for ?? ("bot" as const),
          choices: options.choices,
          note_for: options.note_for ?? [],
          show: (options.show ?? []).map(({ thread_id, name, type, sha256 }) => ({ thread_id, name, type, sha256 })),
          shown_sha256: options.shown_sha256 ?? null,
        },
      ];
    }),
    records: records.map((record) => ({
      name: stepId(record),
      kind: record.kind,
      state: record.state,
      thread_id: record.thread_id,
      url: record.thread_id && threadUrl(record.thread_id),
      outputs: record.result?.outputs ?? null,
      answered_by: record.result?.answered_by ?? null,
      error: record.error,
      started_at: record.created_at,
      ended_at: record.settled_at,
    })),
  };
}

// What a list shows of a run, without what it was given.
const LISTED = sql`r.id, r.recipe, r.version, r.state, r.state_version, r.outputs, r.failure, r.follow, r.agent, r.model, r.effort, r.fast`;

const runsOf = <T>(bot: BotIdentity, columns: Sql, more: Sql) =>
  rows<T>("Loading the recipe runs", sql`
    select ${columns}, json_build_object('name', p.name) as project, case when a.id is not null then json_build_object('name', a.name) end as claude_account
    from recipe_runs r join projects p on p.id = r.project_id left join claude_accounts a on a.id = r.claude_account_id
    where ${bot.verifying ? sql`r.owner_id = ${bot.ownerId}` : sql`r.bot_id = ${bot.id}`} and not hidden(r)
      ${bot.projectIds ? sql`and r.project_id = any(${bot.projectIds})` : nothing} ${more}`);

async function load(bot: BotIdentity, id: string) {
  const [run] = await runsOf<Listed>(bot, sql`r.*`, sql`and r.id = ${id}`);
  if (!run) throw new ToolError("not_found", "There is no such recipe run.");
  return run;
}

const by = ({ client_id, client }: { client_id: string | null; client: { name: string } | null }) => (client_id === null ? "owner" : (client?.name ?? "a bot"));

// What a tool calls a recipe: its name, in a project or for all of them.
async function named(bot: BotIdentity, name: string, project?: string) {
  const projectId = project === undefined ? null : (await findProject(bot, project)).id;
  return { ownerId: bot.ownerId, projectId, name };
}

// The one that is exactly there. A general one is not touched through a project that only uses it.
async function exact(bot: BotIdentity, name: string, project?: string) {
  const where = await named(bot, name, project);
  const recipe = await translated(findRecipe(where));
  if (recipe.project_id === where.projectId) return recipe;
  throw new ToolError("not_found", `${project} has no recipe of its own named ${name}. The one it uses is for every project: leave project out.`);
}

const get = async (bot: BotIdentity, id: string) => present(await load(bot, id), await recordsOf([id]));

async function projectNames(bot: BotIdentity) {
  const own = await rows<{ id: string; name: string }>("Loading the projects", sql`select id, name from projects where owner_id = ${bot.ownerId} and access_lost_at is null`);
  return { names: new Map(own.map(({ id, name }) => [id, name])) };
}

export const botRecipes = {
  get,

  async listOpen(bot: BotIdentity) {
    const open = await runsOf<Shown>(bot, LISTED, sql`and r.state in ('queued', 'running', 'waiting') order by r.created_at`);
    const records = open.length ? await listedRecordsOf(open.map(({ id }) => id)) : [];
    return open.map((run) => present(run, records.filter(({ run_id }) => run_id === run.id)));
  },

  async list(bot: BotIdentity, project?: string) {
    const [recipes, projects] = await Promise.all([recipesOf(bot.ownerId), project === undefined ? projectNames(bot) : findProject(bot, project)]);
    const shown = "id" in projects ? usableIn(recipes, projects.id) : recipes.filter(({ project_id }) => project_id === null || reaches(bot, project_id));
    return shown.map(({ name, project_id, latest_version, latest: { definition, ...saved } }) => ({
      recipe: name,
      project: project_id && ("id" in projects ? project! : (projects.names.get(project_id) ?? null)),
      version: latest_version,
      title: definition.title,
      description: definition.description,
      inputs: definition.inputs,
      starts_after: definition.on?.recipe ?? null,
      saved_by: by(saved),
      saved_at: saved.created_at,
    }));
  },

  async read(bot: BotIdentity, name: string, project?: string, version?: number) {
    const recipe = await translated(findRecipe(await named(bot, name, project)));
    const [stored, versions] = await Promise.all([translated(versionOf(recipe.id, version ?? recipe.latest_version)), versionsOf(recipe.id)]);
    return {
      recipe: recipe.name,
      project: recipe.project_id && project!,
      version: stored.version,
      latest_version: recipe.latest_version,
      source: stored.source,
      versions: versions.map((entry) => ({ version: entry.version, saved_by: by(entry), saved_at: entry.created_at })),
    };
  },

  async save(bot: BotIdentity, input: { recipe: string; project?: string; baseVersion?: number; source: string }) {
    if (!input.project) needsEveryProject(bot, "save a recipe without a project");
    const where = await named(bot, input.recipe, input.project);
    const { version, definition } = await translated(saveRecipe({ ...where, baseVersion: input.baseVersion ?? null, source: input.source, clientId: bot.id }));
    return { recipe: input.recipe, project: input.project ?? null, version, title: definition.title, inputs: definition.inputs };
  },

  async remove(bot: BotIdentity, name: string, project?: string) {
    if (!project) needsEveryProject(bot, "delete a recipe without a project");
    await translated(deleteRecipe((await exact(bot, name, project)).id));
  },

  async activate(bot: BotIdentity, project: string, recipe: string, active: boolean, inputs: Outputs) {
    const { id } = await findProject(bot, project);
    await translated(setActive({ ownerId: bot.ownerId, projectId: id, name: recipe }, active, inputs));
    return (await activeRecipes([id])).map(({ recipe: name, inputs: stored }) => ({ recipe: name, inputs: stored }));
  },

  async start(bot: BotIdentity, input: { project: string; recipe: string; version?: number; inputs: Outputs; accounts: NamedAccount; wanted: WantedModel; follow: boolean; idempotencyKey?: string }) {
    const { id: projectId } = await findProject(bot, input.project);
    const recipe = await translated(findRecipe({ ownerId: bot.ownerId, projectId, name: input.recipe }));
    const { inputs, follow, idempotencyKey, version = recipe.latest_version } = input;
    const { account: accountId, wanted } = await readAccount(bot, input.accounts, input.wanted);
    const run = await translated(startRun({ clientId: bot.id, projectId, recipe, version, inputs, accountId, wanted, follow, idempotencyKey }));
    return get(bot, run.id);
  },

  async answer(bot: BotIdentity, id: string, wait: string, outputs: Outputs, shown?: string) {
    await load(bot, id);
    await translated(answerWait({ runId: id, wait, outputs, shown, clientId: bot.id }), id);
    return get(bot, id);
  },

  async relaunch(bot: BotIdentity, id: string, wanted: { step?: string; follow: boolean }) {
    await translated(relaunchStep(await load(bot, id), wanted));
    return get(bot, id);
  },

  async cancel(bot: BotIdentity, id: string, reason?: string) {
    const run = await load(bot, id);
    await translated(call("cancel_recipe_run", { p_run_id: id, p_reason: reason ?? null }));
    wake({ kind: "discard", run: { id: run.id, owner_id: run.owner_id, project_id: run.project_id } });
    return get(bot, id);
  },
};
