import "server-only";
import { randomUUID } from "node:crypto";
import { agentNames, readOpenCodeKey, readSetupToken, type Agent, type AgentModel } from "@anvil/protocol";
import { call, row, rows } from "../database/client";
import { sql } from "../database/sql";
import { refusalOf } from "../passing";
import { connection } from "../router/server";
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

// What a name was refused for.
function unnamed(name: string, error: unknown): never {
  const { code } = refusalOf(error);
  if (code === "23505") throw new AccountError(`There is already an account named ${name}.`);
  if (code === "23514") throw new AccountError("A name has 1 to 60 characters.");
  throw error;
}

async function find(ownerId: string, id: string) {
  const account = await row<{ agent: Agent; secret_arn: string | null }>("Loading the account", sql`
    select agent, secret_arn from claude_accounts where id = ${id} and owner_id = ${ownerId} and removed_at is null`);
  if (!account) throw new AccountError(GONE);
  return account;
}

export async function loadAccounts(ownerId: string): Promise<Accounts> {
  const { accounts, free_models: freeModels } = await call<{ accounts: Account[]; free_models: AgentModel[] }>("accounts_of", { p_owner: ownerId }, "Loading the accounts");
  return { accounts, freeModels };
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
  if (known.some((account) => account.name.toLowerCase() === name.toLowerCase())) throw new AccountError(`There is already an account named ${name}.`);
  const id = randomUUID();
  const arn = await store.create(agent, id, token);
  try {
    await rows("Adding the account", sql`insert into claude_accounts (id, agent, owner_id, name, secret_arn) values (${id}, ${agent}, ${ownerId}, ${name}, ${arn})`).catch((error) =>
      unnamed(name, error),
    );
  } catch (error) {
    // Nobody would ever find the token again.
    await store.remove(arn);
    throw error;
  }
}

export async function renameAccount(ownerId: string, id: string, name: string) {
  const renamed = await row("Renaming the account", sql`
    update claude_accounts set name = ${name} where id = ${id} and owner_id = ${ownerId} and removed_at is null returning id`).catch((error) => unnamed(name, error));
  if (!renamed) throw new AccountError(GONE);
}

// The shared account is also that of a test person, so only the first person replaces its token, on the page.
export async function replaceToken(ownerId: string, id: string, text: string, mayBeShared: boolean) {
  const { agent, secret_arn: arn } = await find(ownerId, id);
  const token = readToken(agent, text);
  if (arn === null && !mayBeShared) {
    throw new AccountError("Only the owner replaces the token of this account, in Settings, Claude accounts.");
  }
  await secrets().replace(arn, token);
  await rows("Recording the token", sql`
    update claude_accounts set token_at = now(), state = 'connected', state_at = now(), held_until = null, problem = null
    where ${arn === null ? sql`secret_arn is null` : sql`id = ${id} and owner_id = ${ownerId}`}`);
}

// Its projects and threads use the default account from then on. The secret goes first, so that a try that broke can be
// repeated.
export async function removeAccount(ownerId: string, id: string) {
  const { secret_arn: arn } = await find(ownerId, id);
  if (arn === null) throw new AccountError("This account cannot be removed.");
  await secrets().remove(arn);
  await rows("Removing the account", sql`update claude_accounts set removed_at = now() where id = ${id} and owner_id = ${ownerId}`);
}

// A project uses it from its next turn on. Null follows the default account.
export async function chooseForProject(ownerId: string, project: string, agent: Agent, id: string | null) {
  if (id !== null && (await find(ownerId, id)).agent !== agent) throw new AccountError(GONE);
  const chosen = await row("Choosing the account", sql`
    update projects set ${agent === "claude" ? sql`claude_account_id` : sql`opencode_account_id`} = ${id} where id = ${project} and owner_id = ${ownerId} returning id`);
  if (!chosen) throw new AccountError("There is no such project.");
}

// A thread uses it from its next turn on. It has to be one of its agent.
export async function chooseForThread(ownerId: string, thread: string, id: string) {
  const { agent } = await find(ownerId, id);
  const chosen = await row("Choosing the account", sql`
    update threads set claude_account_id = ${id} where id = ${thread} and owner_id = ${ownerId} and agent = ${agent} returning id`);
  if (!chosen) throw new AccountError(`This thread does not work with ${agentNames[agent]}, so it cannot use this account.`);
}
