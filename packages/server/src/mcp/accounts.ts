import "server-only";
import { agentNames, type Agent, type WantedModel } from "@anvil/protocol";
import {
  AccountError,
  addAccount,
  chooseForProject,
  findAccount,
  loadAccounts,
  removeAccount,
  renameAccount,
  replaceToken,
} from "../accounts/accounts";
import type { BotIdentity } from "../tokens/authenticate";
import { projectAccess } from "../github/write-grants";
import { ToolError } from "./errors";
import { needsEveryProject } from "./scope";
import { findProject } from "./threads";

export async function accountWork<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof AccountError) throw new ToolError("account_refused", error.message);
    throw error;
  }
}

// The account that work is to use, by its name among those of one agent.
export type NamedAccount = { claude_account?: string; opencode_account?: string };

// An account of OpenCode also says that OpenCode does the work, when nothing else does.
export async function readAccount(
  bot: BotIdentity,
  { claude_account: claude, opencode_account: openCode }: NamedAccount,
  wanted: WantedModel,
): Promise<{ account?: string; wanted: WantedModel }> {
  if (claude !== undefined && openCode !== undefined) throw new ToolError("invalid_input", "Name a claude_account or an opencode_account, because one agent does the work.");
  const name = claude ?? openCode;
  if (name === undefined) return { account: undefined, wanted };
  const agent = claude === undefined ? "opencode" : "claude";
  const { id } = await accountWork(findAccount(bot.ownerId, agent, name));
  return { account: id, wanted: agent === "opencode" && wanted.model === undefined ? { agent, ...wanted } : wanted };
}

// No answer has a token or a key, because nothing here can read one.
export function botAccounts(agent: Agent) {
  const find = (bot: BotIdentity, name: string) => accountWork(findAccount(bot.ownerId, agent, name));
  const mayChange = (bot: BotIdentity) => needsEveryProject(bot, `change the ${agentNames[agent]} accounts`);

  async function list(bot: BotIdentity) {
    const [{ accounts, freeModels }, own] = await Promise.all([loadAccounts(bot.ownerId), bot.projectIds && projectAccess(bot)]);
    const listed = accounts.filter((account) => account.agent === agent).map(({ name, is_default, state, until, problem, last_used_at, projects, models }) => ({
      [`${agent}_account`]: name, is_default, state, out_of_limit_until: until, problem, last_used_at, models: models?.map(({ id }) => id),
      projects: own ? projects.filter((name) => own.some(({ project }) => project === name)) : projects,
    }));
    return { listed, freeModels: freeModels.map(({ id }) => id) };
  }

  return {
    list,

    async add(bot: BotIdentity, name: string, token: string) {
      mayChange(bot);
      await accountWork(addAccount(bot.ownerId, agent, name, token));
      return list(bot);
    },

    async update(bot: BotIdentity, account: string, { name, token }: { name?: string; token?: string }) {
      mayChange(bot);
      const { id } = await find(bot, account);
      if (token) await accountWork(replaceToken(bot.ownerId, id, token, false));
      if (name) await accountWork(renameAccount(bot.ownerId, id, name));
      return list(bot);
    },

    async remove(bot: BotIdentity, account: string) {
      mayChange(bot);
      await accountWork(removeAccount(bot.ownerId, (await find(bot, account)).id));
      return list(bot);
    },

    async ofProject(bot: BotIdentity, project: string, account: string | null) {
      const [{ id }, chosen] = await Promise.all([findProject(bot, project), account === null ? null : find(bot, account)]);
      await accountWork(chooseForProject(bot.ownerId, id, agent, chosen && chosen.id));
      return list(bot);
    },
  };
}
