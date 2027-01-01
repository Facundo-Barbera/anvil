import "server-only";
import { randomUUID } from "node:crypto";
import { agentNames, readOpenCodeKey, readSetupToken, type Agent, type AgentModel } from "@anvil/protocol";
import { connection } from "@/lib/router/server";
import { adminClient } from "@/lib/supabase/admin";
import type { ClaudeState } from "@/lib/threads/types";

// An account of an agent. The names here say Claude, whose accounts came first.
export type ClaudeAccount = ClaudeState & {
  id: string;
  agent: Agent;
  name: string;
  // What work uses when nobody chose.
  is_default: boolean;
  // Its token is the secret anvil/claude-token, which the first person and a test person have. It cannot be removed.
  is_shared: boolean;
  last_used_at: string | null;
  // The names of the projects that use it.
  projects: string[];
};

export class ClaudeAccountError extends Error {}

const secretOfAgent: Record<Agent, { read: (text: string) => string | null; wrong: string }> = {
  claude: { read: readSetupToken, wrong: "That is not a token of claude setup-token. It starts with sk-ant-oat." },
  opencode: { read: readOpenCodeKey, wrong: "That is not an OpenCode API key. It is one line without spaces, from https://opencode.ai/auth." },
};
const gone = (agent: Agent) => new ClaudeAccountError(`There is no such ${agentNames[agent]} account.`);

function tokens() {
  const store = connection()?.accountSecrets;
  if (!store) throw new ClaudeAccountError("AWS is not connected yet, so anvil cannot store this.");
  return store;
}

function readSecret(agent: Agent, text: string) {
  const { read, wrong } = secretOfAgent[agent];
  const token = read(text);
  if (!token) throw new ClaudeAccountError(wrong);
  return token;
}

function check(what: string, agent: Agent, name: string, error: { code: string } | null) {
  if (error?.code === "23505") throw new ClaudeAccountError(`There is already ${agent === "claude" ? "a" : "an"} ${agentNames[agent]} account named ${name}.`);
  if (error?.code === "23514") throw new ClaudeAccountError("A name has 1 to 60 characters.");
  if (error) throw new Error(`${what} failed: ${error.code}`);
}

async function accountOf(ownerId: string, id: string) {
  const { data, error } = await adminClient()
    .from("claude_accounts")
    .select("agent, secret_arn")
    .eq("id", id)
    .eq("owner_id", ownerId)
    .is("removed_at", null)
    .maybeSingle<{ agent: Agent; secret_arn: string | null }>();
  if (error) throw new Error(`Loading the account failed: ${error.code}`);
  if (!data) throw new ClaudeAccountError("There is no such account.");
  return data;
}

export async function listClaudeAccounts(ownerId: string, agent: Agent = "claude"): Promise<ClaudeAccount[]> {
  // As a read, so that it is given up when the database does not answer. A page waits for it.
  const { data, error } = await adminClient().rpc("claude_accounts_of", { p_owner: ownerId, p_agent: agent }, { get: true });
  if (error) throw new Error(`Loading the accounts failed: ${error.code}`);
  return data;
}

export type OfferedModels = { claude_account_id: string | null; models: AgentModel[] };

// What OpenCode offered when it last worked, with each account and without one. Nothing before its first thread.
export async function offeredModels(ownerId: string): Promise<OfferedModels[]> {
  const { data, error } = await adminClient().from("agent_models").select("claude_account_id, models").eq("owner_id", ownerId).eq("agent", "opencode").returns<OfferedModels[]>();
  if (error) throw new Error(`Loading the models failed: ${error.code}`);
  return data;
}

// The accounts of each agent and what OpenCode offers, for a page where an agent is chosen.
export async function agentsOf(ownerId: string) {
  const [claude, opencode, offered] = await Promise.all([listClaudeAccounts(ownerId), listClaudeAccounts(ownerId, "opencode"), offeredModels(ownerId)]);
  return { accounts: { claude, opencode } satisfies Record<Agent, ClaudeAccount[]>, offered };
}

export type Agents = Awaited<ReturnType<typeof agentsOf>>;

export async function findClaudeAccount(ownerId: string, name: string, agent: Agent = "claude") {
  const accounts = await listClaudeAccounts(ownerId, agent);
  const found = accounts.find((account) => account.name.toLowerCase() === name.trim().toLowerCase());
  if (found) return found;
  const known = accounts.length ? `There is ${accounts.map((account) => account.name).join(", ")}` : `Nobody added one yet, in Settings, ${agentNames[agent]} accounts`;
  throw new ClaudeAccountError(`There is no ${agentNames[agent]} account named ${name}. ${known}.`);
}

export async function addClaudeAccount(ownerId: string, name: string, text: string, agent: Agent = "claude") {
  const token = readSecret(agent, text);
  const store = tokens();
  const known = await listClaudeAccounts(ownerId, agent);
  if (known.some((account) => account.name.toLowerCase() === name.toLowerCase())) check("Adding", agent, name, { code: "23505" });
  const id = randomUUID();
  const arn = await store.create(agent, id, token);
  try {
    const { error } = await adminClient().from("claude_accounts").insert({ id, owner_id: ownerId, name, agent, secret_arn: arn });
    check("Adding the account", agent, name, error);
  } catch (error) {
    // Nobody would ever find the token again.
    await store.remove(arn);
    throw error;
  }
}

export async function renameClaudeAccount(ownerId: string, id: string, name: string) {
  const { agent } = await accountOf(ownerId, id);
  const { data, error } = await adminClient()
    .from("claude_accounts")
    .update({ name })
    .eq("id", id)
    .eq("owner_id", ownerId)
    .is("removed_at", null)
    .select("id");
  check("Renaming the account", agent, name, error);
  if (!data?.length) throw gone(agent);
}

// The shared account is also that of a test person, so only the first person replaces its token, on the page.
export async function replaceClaudeToken(ownerId: string, id: string, text: string, mayBeShared: boolean) {
  const { agent, secret_arn: arn } = await accountOf(ownerId, id);
  const token = readSecret(agent, text);
  if (arn === null && !mayBeShared) {
    throw new ClaudeAccountError("Only the owner replaces the token of this account, in Settings, Claude accounts.");
  }
  await tokens().replace(arn, token);
  const stored = adminClient()
    .from("claude_accounts")
    .update({ token_at: new Date().toISOString(), state: "connected", state_at: new Date().toISOString(), held_until: null, problem: null });
  const { error } = await (arn === null ? stored.is("secret_arn", null) : stored.eq("id", id));
  if (error) throw new Error(`Recording the token failed: ${error.code}`);
}

// Its projects and threads use the default account from then on. The secret goes first, so that a try that broke can be
// repeated.
export async function removeClaudeAccount(ownerId: string, id: string) {
  const { secret_arn: arn } = await accountOf(ownerId, id);
  if (arn === null) throw new ClaudeAccountError("This account cannot be removed.");
  await tokens().remove(arn);
  const { error } = await adminClient().from("claude_accounts").update({ removed_at: new Date().toISOString() }).eq("id", id).eq("owner_id", ownerId);
  if (error) throw new Error(`Removing the account failed: ${error.code}`);
}

// What uses it from its next turn on. Null follows the project, and a project then follows the default account of the agent.
export async function chooseClaudeAccount(ownerId: string, where: { project: string } | { thread: string }, id: string | null, agent: Agent = "claude") {
  if (id !== null && (await accountOf(ownerId, id)).agent !== agent) throw gone(agent);
  const client = adminClient();
  const { data, error } = await ("project" in where
    ? client.from("projects").update(agent === "claude" ? { claude_account_id: id } : { opencode_account_id: id }).eq("id", where.project)
    : client.from("threads").update({ claude_account_id: id }).eq("id", where.thread).eq("agent", agent)
  )
    .eq("owner_id", ownerId)
    .select("id");
  if (error) throw new Error(`Choosing the account failed: ${error.code}`);
  if (!data.length) throw new ClaudeAccountError(`There is no such project, or no such thread that works with ${agentNames[agent]}.`);
}
