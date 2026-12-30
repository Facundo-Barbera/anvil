import "server-only";
import { z } from "zod";
import { recipes, type Outputs, type RecipeEvent, type StoredRecord, type WaitOptions } from "@anvil/recipes";
import { adminClient } from "@/lib/supabase/admin";
import type { ThreadState } from "@/lib/threads/types";

export class RecipeError extends Error {
  constructor(
    readonly code: "not_found" | "invalid_input" | "invalid_state" | "idempotency_conflict",
    message: string,
  ) {
    super(message);
  }
}

export type RecipeRun = {
  id: string;
  client_id: string;
  project_id: string;
  recipe: string;
  version: number;
  inputs: Outputs;
  event: RecipeEvent | null;
  state: ThreadState;
  state_version: number;
  outputs: Record<string, Outputs>;
  failure: string | null;
  created_at: string;
  updated_at: string;
};

type ShownWait = WaitOptions & { shown_sha256?: string };

export type RecipeRecord = StoredRecord & {
  run_id: string;
  kind: "thread" | "step" | "wait";
  thread_id: string | null;
  options: ShownWait;
  created_at: string;
  settled_at: string | null;
};

type Rule = { code: string; message: string };

const refusals: Record<string, string> = {
  invalid_state: "The recipe run has already ended, or something it needs is in use.",
  idempotency_conflict: "This idempotency_key was already used for a different run.",
};

export async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await adminClient().rpc(name, args);
  if (!error) return data as T;
  const { code, message } = error as Rule;
  if (code === "P0001" && refusals[message]) throw new RecipeError(message as RecipeError["code"], refusals[message]);
  throw new Error(`${name} failed: ${code} ${message}`);
}

export const findRecipe = (name: string) => recipes.find((recipe) => recipe.name === name);

type Starting = { clientId: string; projectId: string; recipe: string; inputs: Outputs; event?: RecipeEvent; idempotencyKey?: string };

export async function startRun({ clientId, projectId, recipe: name, inputs, event, idempotencyKey }: Starting) {
  const recipe = findRecipe(name);
  const { data: activation, error } = await adminClient()
    .from("recipe_activations")
    .select("inputs")
    .eq("project_id", projectId)
    .eq("recipe", name)
    .maybeSingle<{ inputs: Outputs }>();
  if (error) throw new Error(`Loading the activation failed: ${error.code}`);
  if (!recipe || !activation) {
    throw new RecipeError("not_found", `The recipe ${name} is not active for this project. Turn it on with activate_recipe.`);
  }
  const given = recipe.input.safeParse({ ...activation.inputs, ...inputs });
  if (!given.success) throw new RecipeError("invalid_input", z.prettifyError(given.error));
  return call<RecipeRun>("start_recipe_run", {
    p_client_id: clientId,
    p_project_id: projectId,
    p_recipe: recipe.name,
    p_version: recipe.version,
    p_inputs: given.data,
    p_event: event ?? null,
    p_concurrency_group: recipe.concurrency?.group ?? null,
    p_concurrency_limit: recipe.concurrency?.limit ?? null,
    p_idempotency_key: idempotencyKey ?? null,
  });
}

export async function activeRecipes(projectIds: string[]) {
  const { data, error } = await adminClient()
    .from("recipe_activations")
    .select("project_id, recipe, inputs")
    .in("project_id", projectIds)
    .order("recipe")
    .returns<{ project_id: string; recipe: string; inputs: Outputs }[]>();
  if (error) throw new Error(`Loading the active recipes failed: ${error.code}`);
  return data;
}

export async function setActive(projectId: string, recipe: string, active: boolean, inputs: Outputs) {
  const table = adminClient().from("recipe_activations");
  const { error } = active
    ? await table.upsert({ project_id: projectId, recipe, inputs })
    : await table.delete().eq("project_id", projectId).eq("recipe", recipe);
  if (error) throw new Error(`Changing the activation failed: ${error.code}`);
}

export async function recordsOf(runIds: string[]) {
  const { data, error } = await adminClient()
    .from("recipe_records")
    .select("*")
    .in("run_id", runIds)
    .order("created_at")
    .returns<RecipeRecord[]>();
  if (error) throw new Error(`Loading the records of a run failed: ${error.code}`);
  return data;
}
