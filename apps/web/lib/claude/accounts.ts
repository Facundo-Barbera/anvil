import "server-only";
import { randomUUID } from "node:crypto";
import { readSetupToken } from "@anvil/protocol";
import { connection } from "@/lib/router/server";
import { adminClient } from "@/lib/supabase/admin";
import type { ClaudeState } from "@/lib/threads/types";

export type ClaudeAccount = ClaudeState & {
  id: string;
  name: string;
  // Its token is the secret anvil/claude-token, and it cannot be removed.
  is_default: boolean;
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

function check(what: string, name: string, error: { code: string } | null) {
  if (error?.code === "23505") throw new ClaudeAccountError(`There is already a Claude account named ${name}.`);
  if (error?.code === "23514") throw new ClaudeAccountError("A name has 1 to 60 characters.");
  if (error) throw new Error(`${what} failed: ${error.code}`);
}

async function secretOf(ownerId: string, id: string) {
  const { data, error } = await adminClient()
    .from("claude_accounts")
    .select("secret_arn")
    .eq("id", id)
    .eq("owner_id", ownerId)
    .is("removed_at", null)
    .maybeSingle<{ secret_arn: string | null }>();
  if (error) throw new Error(`Loading the Claude account failed: ${error.code}`);
  if (!data) throw new ClaudeAccountError(GONE);
  return data.secret_arn;
}

export async function listClaudeAccounts(ownerId: string): Promise<ClaudeAccount[]> {
  const { data, error } = await adminClient().rpc("claude_accounts_of", { p_owner: ownerId });
  if (error) throw new Error(`Loading the Claude accounts failed: ${error.code}`);
  return data;
}

export async function findClaudeAccount(ownerId: string, name: string) {
  const accounts = await listClaudeAccounts(ownerId);
  const found = accounts.find((account) => account.name.toLowerCase() === name.trim().toLowerCase());
  if (found) return found;
  throw new ClaudeAccountError(`There is no Claude account named ${name}. There is ${accounts.map((account) => account.name).join(", ")}.`);
}

export async function addClaudeAccount(ownerId: string, name: string, text: string) {
  const token = readToken(text);
  const store = tokens();
  const known = await listClaudeAccounts(ownerId);
  if (known.some((account) => account.name.toLowerCase() === name.toLowerCase())) check("Adding", name, { code: "23505" });
  const id = randomUUID();
  const arn = await store.create(id, token);
  try {
    const { error } = await adminClient().from("claude_accounts").insert({ id, owner_id: ownerId, name, secret_arn: arn });
    check("Adding the Claude account", name, error);
  } catch (error) {
    // Nobody would ever find the token again.
    await store.remove(arn);
    throw error;
  }
}

export async function renameClaudeAccount(ownerId: string, id: string, name: string) {
  const { data, error } = await adminClient()
    .from("claude_accounts")
    .update({ name })
    .eq("id", id)
    .eq("owner_id", ownerId)
    .is("removed_at", null)
    .select("id");
  check("Renaming the Claude account", name, error);
  if (!data?.length) throw new ClaudeAccountError(GONE);
}

// The default account is also that of the test user, so only its owner replaces its token, on the page.
export async function replaceClaudeToken(ownerId: string, id: string, text: string, mayBeDefault: boolean) {
  const token = readToken(text);
  const arn = await secretOf(ownerId, id);
  if (arn === null && !mayBeDefault) {
    throw new ClaudeAccountError("Only the owner replaces the token of the default account, in Settings, Claude accounts.");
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
  const arn = await secretOf(ownerId, id);
  if (arn === null) throw new ClaudeAccountError("The default account cannot be removed.");
  await tokens().remove(arn);
  const { error } = await adminClient().from("claude_accounts").update({ removed_at: new Date().toISOString() }).eq("id", id);
  if (error) throw new Error(`Removing the Claude account failed: ${error.code}`);
}

// What uses it from its next turn on. Null follows the project, and a project then follows the default account.
export async function chooseClaudeAccount(ownerId: string, where: { project: string } | { thread: string }, id: string | null) {
  if (id !== null) await secretOf(ownerId, id);
  const [table, row] = "project" in where ? (["projects", where.project] as const) : (["threads", where.thread] as const);
  const { data, error } = await adminClient().from(table).update({ claude_account_id: id }).eq("id", row).eq("owner_id", ownerId).select("id");
  if (error) throw new Error(`Choosing the Claude account failed: ${error.code}`);
  if (!data.length) throw new ClaudeAccountError("There is no such project or thread.");
}
