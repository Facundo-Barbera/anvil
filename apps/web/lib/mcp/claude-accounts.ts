import "server-only";
import {
  addClaudeAccount,
  chooseClaudeAccount,
  ClaudeAccountError,
  findClaudeAccount,
  listClaudeAccounts,
  removeClaudeAccount,
  renameClaudeAccount,
  replaceClaudeToken,
} from "@/lib/claude/accounts";
import type { BotIdentity } from "@/lib/tokens/authenticate";
import { projectAccess } from "@/lib/github/write-grants";
import { ToolError } from "./errors";
import { needsEveryProject } from "./scope";
import { findProject } from "./threads";

export async function accountWork<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof ClaudeAccountError) throw new ToolError("claude_account_refused", error.message);
    throw error;
  }
}

const find = (bot: BotIdentity, name: string) => accountWork(findClaudeAccount(bot.ownerId, name));

export const accountId = async (bot: BotIdentity, name: string | undefined) => (name === undefined ? undefined : (await find(bot, name)).id);

async function list(bot: BotIdentity) {
  const [accounts, own] = await Promise.all([listClaudeAccounts(bot.ownerId), bot.projectIds && projectAccess(bot)]);
  return accounts.map(({ name, is_default, state, until, problem, last_used_at, projects }) => ({
    claude_account: name, is_default, state, out_of_limit_until: until, problem, last_used_at,
    projects: own ? projects.filter((name) => own.some(({ project }) => project === name)) : projects,
  }));
}

const mayChange = (bot: BotIdentity) => needsEveryProject(bot, "change the Claude accounts");

// No answer has a token, because nothing here can read one.
export const botClaudeAccounts = {
  list,

  async add(bot: BotIdentity, name: string, token: string) {
    mayChange(bot);
    await accountWork(addClaudeAccount(bot.ownerId, name, token));
    return list(bot);
  },

  async update(bot: BotIdentity, account: string, { name, token }: { name?: string; token?: string }) {
    mayChange(bot);
    const { id } = await find(bot, account);
    if (token) await accountWork(replaceClaudeToken(bot.ownerId, id, token, false));
    if (name) await accountWork(renameClaudeAccount(bot.ownerId, id, name));
    return list(bot);
  },

  async remove(bot: BotIdentity, account: string) {
    mayChange(bot);
    await accountWork(removeClaudeAccount(bot.ownerId, (await find(bot, account)).id));
    return list(bot);
  },

  async ofProject(bot: BotIdentity, project: string, account: string | null) {
    const [{ id }, chosen] = await Promise.all([findProject(bot, project), account === null ? null : find(bot, account)]);
    await accountWork(chooseClaudeAccount(bot.ownerId, { project: id }, chosen && chosen.id));
    return list(bot);
  },
};
