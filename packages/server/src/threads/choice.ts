import { chooseModel, defaultChoice, readChoice, type ModelChoice, type StoredChoice, type WantedModel } from "@anvil/protocol";
import type { SupabaseClient } from "@supabase/supabase-js";

export const CHOICE = "agent, model, effort, fast";

// Threads from before the choice had a default of their own, and they keep it.
const earlier: ModelChoice = { agent: "claude", model: "sonnet", effort: "medium", fast: false };

// What the next turn of a thread uses.
export const choiceOf = (thread: StoredChoice) => readChoice(thread) ?? earlier;

async function stored(client: SupabaseClient, table: "projects" | "threads", id: string) {
  const { data, error } = await client.from(table).select(CHOICE).eq("id", id).maybeSingle<StoredChoice>();
  if (error) throw new Error(`Loading the choice of a model failed: ${error.code}`);
  return data ?? {};
}

export const choiceOfThread = async (client: SupabaseClient, id: string) => choiceOf(await stored(client, "threads", id));
export const choiceOfProject = async (client: SupabaseClient, id?: string) => (id && readChoice(await stored(client, "projects", id))) || defaultChoice;

// What new threads and runs of the project use. False when the owner has no such project.
export async function chooseForProject(client: SupabaseClient, ownerId: string, id: string, choice: ModelChoice) {
  const { data, error } = await client.from("projects").update(choice).eq("id", id).eq("owner_id", ownerId).select("id");
  if (error) throw new Error(`Choosing the model of a project failed: ${error.code}`);
  return data.length > 0;
}

export const wantsModel = ({ agent, model, effort, fast }: WantedModel) =>
  agent !== undefined || model !== undefined || effort !== undefined || fast !== undefined;

// Null when nothing was asked for, so that what is there stays as it is.
export const changedChoice = (base: ModelChoice, wanted: WantedModel) => (wantsModel(wanted) ? chooseModel(base, wanted) : null);

// As the functions of the database take it.
export const choiceArgs = (choice: ModelChoice | null) => ({
  p_agent: choice?.agent ?? null,
  p_model: choice?.model ?? null,
  p_effort: choice?.effort ?? null,
  p_fast: choice?.fast ?? null,
});
