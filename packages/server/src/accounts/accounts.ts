import "server-only";
import { randomUUID } from "node:crypto";
import { agentNames, readOpenCodeKey, readSetupToken, type Agent, type AgentModel } from "@anvil/protocol";
import { connection } from "../router/server";
import { adminClient } from "../supabase/admin";
import type { AccountState } from "../threads/types";

// What an agent signs in with: for Claude a token of claude setup-token, and for OpenCode an API key.
export type Account = AccountState & {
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
  // The models that OpenCode had with it in its last turn. Those of Claude are the same for every account.
  models?: AgentModel[];
};

// Everything that work can choose: the accounts, and the models that OpenCode has without one.
export type Accounts = { accounts: Account[]; freeModels: AgentModel[] };

export class AccountError extends Error {}

const NOT_ONE: Record<Agent, string> = {
  claude: "That is not a token of claude setup-token. It starts with sk-ant-oat.",
  opencode: "That is not an API key of OpenCode. It is one word without spaces, as opencode.ai shows it.",
};
const GONE = "There is no such account.";

function secrets() {
  const store = connection()?.accountSecrets;
  if (!store) throw new AccountError("AWS is not connected yet, so anvil cannot store it.");
  return store;
}

function readToken(agent: Agent, text: string) {
  const token = agent === "claude" ? readSetupToken(text) : readOpenCodeKey(text);
  if (!token) throw new AccountError(NOT_ONE[agent]);
  return token;
}

function check(what: string, name: string, error: { code: string } | null) {
  if (error?.code === "23505") throw new AccountError(`There is already an account named ${name}.`);
  if (error?.code === "23514") throw new AccountError("A name has 1 to 60 characters.");
  if (error) throw new Error(`${what} failed: ${error.code}`);
}

async function find(ownerId: string, id: string) {
  const { data, error } = await adminClient()
    .from("claude_accounts")
    .select("agent, secret_arn")
    .eq("id", id)
    .eq("owner_id", ownerId)
    .is("removed_at", null)
    .maybeSingle<{ agent: Agent; secret_arn: string | null }>();
  if (error) throw new Error(`Loading the account failed: ${error.code}`);
  if (!data) throw new AccountError(GONE);
  return data;
}

export async function loadAccounts(ownerId: string): Promise<Accounts> {
  // As a read, so that it is given up when the database does not answer. A page waits for it.
  const { data, error } = await adminClient().rpc("accounts_of", { p_owner: ownerId }, { get: true });
  if (error) throw new Error(`Loading the accounts failed: ${error.code}`);
  return { accounts: data.accounts, freeModels: data.free_models };
}

const listAccounts = async (ownerId: string, agent: Agent) => (await loadAccounts(ownerId)).accounts.filter((account) => account.agent === agent);

export async function findAccount(ownerId: string, agent: Agent, name: string) {
  const accounts = await listAccounts(ownerId, agent);
  const found = accounts.find((account) => account.name.toLowerCase() === name.trim().toLowerCase());
  if (found) return found;
  const known = accounts.length ? `There is ${accounts.map((account) => account.name).join(", ")}` : `Nobody added one yet, in Settings, ${agentNames[agent]} accounts`;
  throw new AccountError(`There is no ${agentNames[agent]} account named ${name}. ${known}.`);
}

export async function addAccount(ownerId: string, agent: Agent, name: string, text: string) {
  const token = readToken(agent, text);
  const store = secrets();
  const known = await listAccounts(ownerId, agent);
  if (known.some((account) => account.name.toLowerCase() === name.toLowerCase())) check("Adding", name, { code: "23505" });
  const id = randomUUID();
  const arn = await store.create(agent, id, token);
  try {
    const { error } = await adminClient().from("claude_accounts").insert({ id, agent, owner_id: ownerId, name, secret_arn: arn });
    check("Adding the account", name, error);
  } catch (error) {
    // Nobody would ever find the token again.
    await store.remove(arn);
    throw error;
  }
}

export async function renameAccount(ownerId: string, id: string, name: string) {
  const { data, error } = await adminClient()
    .from("claude_accounts")
    .update({ name })
    .eq("id", id)
    .eq("owner_id", ownerId)
    .is("removed_at", null)
    .select("id");
  check("Renaming the account", name, error);
  if (!data?.length) throw new AccountError(GONE);
}

// The shared account is also that of a test person, so only the first person replaces its token, on the page.
export async function replaceToken(ownerId: string, id: string, text: string, mayBeShared: boolean) {
  const { agent, secret_arn: arn } = await find(ownerId, id);
  const token = readToken(agent, text);
  if (arn === null && !mayBeShared) {
    throw new AccountError("Only the owner replaces the token of this account, in Settings, Claude accounts.");
  }
  await secrets().replace(arn, token);
  const stored = adminClient()
    .from("claude_accounts")
    .update({ token_at: new Date().toISOString(), state: "connected", state_at: new Date().toISOString(), held_until: null, problem: null });
  const { error } = await (arn === null ? stored.is("secret_arn", null) : stored.eq("id", id));
  if (error) throw new Error(`Recording the token failed: ${error.code}`);
}

// Its projects and threads use the default account from then on. The secret goes first, so that a try that broke can be
// repeated.
export async function removeAccount(ownerId: string, id: string) {
  const { secret_arn: arn } = await find(ownerId, id);
  if (arn === null) throw new AccountError("This account cannot be removed.");
  await secrets().remove(arn);
  const { error } = await adminClient().from("claude_accounts").update({ removed_at: new Date().toISOString() }).eq("id", id).eq("owner_id", ownerId);
  if (error) throw new Error(`Removing the account failed: ${error.code}`);
}

// A project uses it from its next turn on. Null follows the default account.
export async function chooseForProject(ownerId: string, project: string, agent: Agent, id: string | null) {
  if (id !== null && (await find(ownerId, id)).agent !== agent) throw new AccountError(GONE);
  const change = agent === "claude" ? { claude_account_id: id } : { opencode_account_id: id };
  const { data, error } = await adminClient().from("projects").update(change).eq("id", project).eq("owner_id", ownerId).select("id");
  if (error) throw new Error(`Choosing the account failed: ${error.code}`);
  if (!data.length) throw new AccountError("There is no such project.");
}

// A thread uses it from its next turn on. It has to be one of its agent.
export async function chooseForThread(ownerId: string, thread: string, id: string) {
  const { agent } = await find(ownerId, id);
  const { data, error } = await adminClient().from("threads").update({ claude_account_id: id }).eq("id", thread).eq("owner_id", ownerId).eq("agent", agent).select("id");
  if (error) throw new Error(`Choosing the account failed: ${error.code}`);
  if (!data.length) throw new AccountError(`This thread does not work with ${agentNames[agent]}, so it cannot use this account.`);
}
