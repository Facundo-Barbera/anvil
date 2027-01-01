import "server-only";
import { call, row, rows } from "../database/client";
import { sql } from "../database/sql";
import { randomUUID } from "node:crypto";
import { readSetupToken } from "@anvil/protocol";
import { refusalOf } from "../passing";
import { connection } from "../router/server";
import type { ClaudeState } from "../threads/types";

export type ClaudeAccount = ClaudeState & {
  id: string;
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

const NOT_A_TOKEN = "That is not a token of claude setup-token. It starts with sk-ant-oat.";
const GONE = "There is no such Claude account.";

function tokens() {
  const store = connection()?.claudeTokens;
  if (!store) throw new ClaudeAccountError("AWS is not connected yet, so anvil cannot store a token.");
  return store;
}

function readToken(text: string) {
  const token = readSetupToken(text);
  if (!token) throw new ClaudeAccountError(NOT_A_TOKEN);
  return token;
}

// What a name was refused for.
function unnamed(name: string, error: unknown): never {
  const { code } = refusalOf(error);
  if (code === "23505") throw new ClaudeAccountError(`There is already a Claude account named ${name}.`);
  if (code === "23514") throw new ClaudeAccountError("A name has 1 to 60 characters.");
  throw error;
}

async function secretOf(ownerId: string, id: string) {
  const account = await row<{ secret_arn: string | null }>("Loading the Claude account", sql`
    select secret_arn from claude_accounts where id = ${id} and owner_id = ${ownerId} and removed_at is null`);
  if (!account) throw new ClaudeAccountError(GONE);
  return account.secret_arn;
}

export const listClaudeAccounts = (ownerId: string) =>
  call<ClaudeAccount[]>("claude_accounts_of", { p_owner: ownerId }, "Loading the Claude accounts");

export async function findClaudeAccount(ownerId: string, name: string) {
  const accounts = await listClaudeAccounts(ownerId);
  const found = accounts.find((account) => account.name.toLowerCase() === name.trim().toLowerCase());
  if (found) return found;
  const known = accounts.length ? `There is ${accounts.map((account) => account.name).join(", ")}` : "Nobody added one yet, in Settings, Claude accounts";
  throw new ClaudeAccountError(`There is no Claude account named ${name}. ${known}.`);
}

export async function addClaudeAccount(ownerId: string, name: string, text: string) {
  const token = readToken(text);
  const store = tokens();
  const known = await listClaudeAccounts(ownerId);
  if (known.some((account) => account.name.toLowerCase() === name.toLowerCase())) throw new ClaudeAccountError(`There is already a Claude account named ${name}.`);
  const id = randomUUID();
  const arn = await store.create(id, token);
  try {
    await rows("Adding the Claude account", sql`insert into claude_accounts (id, owner_id, name, secret_arn) values (${id}, ${ownerId}, ${name}, ${arn})`).catch((error) =>
      unnamed(name, error),
    );
  } catch (error) {
    // Nobody would ever find the token again.
    await store.remove(arn);
    throw error;
  }
}

export async function renameClaudeAccount(ownerId: string, id: string, name: string) {
  const renamed = await row("Renaming the Claude account", sql`
    update claude_accounts set name = ${name} where id = ${id} and owner_id = ${ownerId} and removed_at is null returning id`).catch((error) => unnamed(name, error));
  if (!renamed) throw new ClaudeAccountError(GONE);
}

// The shared account is also that of a test person, so only the first person replaces its token, on the page.
export async function replaceClaudeToken(ownerId: string, id: string, text: string, mayBeShared: boolean) {
  const token = readToken(text);
  const arn = await secretOf(ownerId, id);
  if (arn === null && !mayBeShared) {
    throw new ClaudeAccountError("Only the owner replaces the token of this account, in Settings, Claude accounts.");
  }
  await tokens().replace(arn, token);
  await rows("Recording the token", sql`
    update claude_accounts set token_at = now(), state = 'connected', state_at = now(), held_until = null, problem = null
    where ${arn === null ? sql`secret_arn is null` : sql`id = ${id} and owner_id = ${ownerId}`}`);
}

// Its projects and threads use the default account from then on. The secret goes first, so that a try that broke can be
// repeated.
export async function removeClaudeAccount(ownerId: string, id: string) {
  const arn = await secretOf(ownerId, id);
  if (arn === null) throw new ClaudeAccountError("This account cannot be removed.");
  await tokens().remove(arn);
  await rows("Removing the Claude account", sql`update claude_accounts set removed_at = now() where id = ${id} and owner_id = ${ownerId}`);
}

// What uses it from its next turn on. Null follows the project, and a project then follows the default account.
export async function chooseClaudeAccount(ownerId: string, where: { project: string } | { thread: string }, id: string | null) {
  if (id !== null) await secretOf(ownerId, id);
  const chosen = await row("Choosing the Claude account", "project" in where
    ? sql`update projects set claude_account_id = ${id} where id = ${where.project} and owner_id = ${ownerId} returning id`
    : sql`update threads set claude_account_id = ${id} where id = ${where.thread} and owner_id = ${ownerId} returning id`);
  if (!chosen) throw new ClaudeAccountError("There is no such project or thread.");
}
