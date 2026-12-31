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
import { ToolError } from "./errors";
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

const list = async (bot: BotIdentity) =>
  (await listClaudeAccounts(bot.ownerId)).map(({ name, is_default, state, until, problem, last_used_at, projects }) => ({
    claude_account: name, is_default, state, out_of_limit_until: until, problem, last_used_at, projects,
  }));

// No answer has a token, because nothing here can read one.
export const botClaudeAccounts = {
  list,

  async add(bot: BotIdentity, name: string, token: string) {
    await accountWork(addClaudeAccount(bot.ownerId, name, token));
    return list(bot);
  },

  async update(bot: BotIdentity, account: string, { name, token }: { name?: string; token?: string }) {
    const { id } = await find(bot, account);
    if (token) await accountWork(replaceClaudeToken(bot.ownerId, id, token, false));
    if (name) await accountWork(renameClaudeAccount(bot.ownerId, id, name));
    return list(bot);
  },

  async remove(bot: BotIdentity, account: string) {
    await accountWork(removeClaudeAccount(bot.ownerId, (await find(bot, account)).id));
    return list(bot);
  },

  async ofProject(bot: BotIdentity, project: string, account: string | null) {
    const [{ id }, chosen] = await Promise.all([findProject(bot, project), account === null ? null : find(bot, account)]);
    await accountWork(chooseClaudeAccount(bot.ownerId, { project: id }, chosen && chosen.id));
    return list(bot);
  },
};
