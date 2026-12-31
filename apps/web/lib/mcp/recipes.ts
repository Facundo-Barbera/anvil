import "server-only";
import type { Outputs } from "@anvil/recipes";
import { activeRecipes, answerWait, call, RecipeError, recordsOf, setActive, startRun, stepId, type RecipeRecord, type RecipeRun } from "@/lib/recipes/runs";
import { adminClient } from "@/lib/supabase/admin";
import type { BotIdentity } from "@/lib/tokens/authenticate";
import { ToolError } from "./errors";
import { runUrl, threadUrl } from "./links";
import { findProject } from "./threads";

type Listed = RecipeRun & { project: { name: string } };

async function translated<T>(work: Promise<T>, runId?: string): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof RecipeError) {
      throw new ToolError(error.code, error.message, error.code === "owner_decides" && runId ? { reviewUrl: runUrl(runId) } : {});
    }
    throw error;
  }
}

function present(run: Listed, records: RecipeRecord[]) {
  return {
    recipe_run_id: run.id,
    recipe: run.recipe,
    version: run.version,
    project: run.project.name,
    state: run.state,
    state_version: run.state_version,
    outputs: run.outputs,
    failure: run.failure,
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

const runsOf = (bot: BotIdentity) =>
  adminClient().from("recipe_runs").select("*, project:projects(name)").eq("client_id", bot.id);

async function load(bot: BotIdentity, id: string) {
  const { data, error } = await runsOf(bot).eq("id", id).maybeSingle<Listed>();
  if (error) throw new Error(`Loading the recipe run failed: ${error.code}`);
  if (!data) throw new ToolError("not_found", "There is no such recipe run.");
  return data;
}

const get = async (bot: BotIdentity, id: string) => present(await load(bot, id), await recordsOf([id]));

export const botRecipes = {
  get,

  async listOpen(bot: BotIdentity) {
    const { data, error } = await runsOf(bot)
      .in("state", ["queued", "running", "waiting"])
      .order("created_at")
      .returns<Listed[]>();
    if (error) throw new Error(`Listing the recipe runs failed: ${error.code}`);
    const records = data.length ? await recordsOf(data.map(({ id }) => id)) : [];
    return data.map((run) => present(run, records.filter(({ run_id }) => run_id === run.id)));
  },

  async activate(bot: BotIdentity, project: string, recipe: string, active: boolean, inputs: Outputs) {
    const { id } = await findProject(bot, project);
    await setActive(id, recipe, active, inputs);
    return (await activeRecipes([id])).map(({ recipe: name, inputs: stored }) => ({ recipe: name, inputs: stored }));
  },

  async start(bot: BotIdentity, input: { project: string; recipe: string; inputs: Outputs; idempotencyKey?: string }) {
    const { id: projectId } = await findProject(bot, input.project);
    const run = await translated(startRun({ ...input, clientId: bot.id, projectId }));
    return get(bot, run.id);
  },

  async answer(bot: BotIdentity, id: string, wait: string, outputs: Outputs, shown?: string) {
    await load(bot, id);
    await translated(answerWait({ runId: id, wait, outputs, shown, clientId: bot.id }), id);
    return get(bot, id);
  },

  async cancel(bot: BotIdentity, id: string, reason?: string) {
    await load(bot, id);
    await translated(call("cancel_recipe_run", { p_run_id: id, p_reason: reason ?? null }));
    return get(bot, id);
  },
};
