import { agentNames, chooseModel, defaultChoice, ModelChoiceError, readAgent, readChoice, type Agent, type ModelChoice, type StoredChoice, type WantedAgent, type WantedModel } from "@anvil/protocol";
import type { SupabaseClient } from "@supabase/supabase-js";

export const CHOICE = "model, effort, fast, agent, agent_model";

// Threads from before the choice had a default of their own, and they keep it.
const earlier: ModelChoice = { model: "sonnet", effort: "medium", fast: false };

// What the next turn of a thread uses.
export const choiceOf = (thread: StoredChoice) => readChoice(thread) ?? earlier;

type OfThread = StoredChoice & { agent?: string | null };

async function stored(client: SupabaseClient, table: "projects" | "threads", id: string) {
  const { data, error } = await client.from(table).select(CHOICE).eq("id", id).maybeSingle<OfThread>();
  if (error) throw new Error(`Loading the choice of a model failed: ${error.code}`);
  return data ?? {};
}

export const choiceOfProject = async (client: SupabaseClient, id?: string) => (id && readChoice(await stored(client, "projects", id))) || defaultChoice;

// What new threads and runs of the project use. False when the owner has no such project.
export async function chooseForProject(client: SupabaseClient, ownerId: string, id: string, choice: ModelChoice) {
  const { data, error } = await client.from("projects").update(choice).eq("id", id).eq("owner_id", ownerId).select("id");
  if (error) throw new Error(`Choosing the model of a project failed: ${error.code}`);
  return data.length > 0;
}

export const wantsModel = ({ model, effort, fast }: WantedModel) => model !== undefined || effort !== undefined || fast !== undefined;

// What a thread that is there works with from now on. Null when nothing was asked for, so that it stays as it is.
export function changedChoice(thread: OfThread, wanted: WantedModel) {
  if (!wantsModel(wanted)) return null;
  const agent = readAgent(thread.agent);
  if (agent !== "claude") throw new ModelChoiceError(`This thread works with ${agentNames[agent]}, and it keeps its agent. model, effort and fast are for Claude. ${agentNames[agent]} takes agent_model, such as in reply.`);
  return chooseModel(choiceOf(thread), wanted);
}

export const changedChoiceOf = async (client: SupabaseClient, threadId: string, wanted: WantedModel) =>
  wantsModel(wanted) ? changedChoice(await stored(client, "threads", threadId), wanted) : null;

// As the functions of the database take it.
export const choiceArgs = (choice: ModelChoice | null) => ({
  p_model: choice?.model ?? null,
  p_effort: choice?.effort ?? null,
  p_fast: choice?.fast ?? null,
});

// Null leaves the agent to the flow or the project.
export const agentArgs = ({ agent, agent_model }: { agent?: Agent | null; agent_model?: string | null }) => ({ p_agent: agent ?? null, p_agent_model: agent_model ?? null });

// Another agent has other models, so the one that was there goes.
export async function chooseAgentForProject(client: SupabaseClient, ownerId: string, id: string, { agent, agent_model }: Required<Pick<WantedAgent, "agent">> & WantedAgent) {
  const { data, error } = await client.from("projects").update({ agent, agent_model: agent_model ?? null }).eq("id", id).eq("owner_id", ownerId).select("id");
  if (error) throw new Error(`Choosing the agent of a project failed: ${error.code}`);
  return data.length > 0;
}
