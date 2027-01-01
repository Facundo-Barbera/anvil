import "server-only";
import type { Agent } from "@anvil/protocol";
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

// The accounts as the tools take them, by the agent that they are for.
export type NamedAccounts = { claude?: string; opencode?: string };

// The account that somebody named for the work of this agent.
export async function accountId(bot: BotIdentity, agent: Agent, { claude, opencode }: NamedAccounts) {
  const [name, other] = agent === "claude" ? [claude, opencode] : [opencode, claude];
  if (other !== undefined) {
    throw new ToolError("invalid_input", agent === "claude" ? "This works with Claude, and opencode_account is for OpenCode. Name the agent too." : "This works with OpenCode, and claude_account is for Claude.");
  }
  return name === undefined ? undefined : (await accountWork(findClaudeAccount(bot.ownerId, name, agent))).id;
}

// No answer has a token or a key, because nothing here can read one.
function accountsOf(agent: Agent) {
  const find = (bot: BotIdentity, name: string) => accountWork(findClaudeAccount(bot.ownerId, name, agent));
  const mayChange = (bot: BotIdentity) => needsEveryProject(bot, "change the accounts of agents");

  async function list(bot: BotIdentity) {
    const [accounts, own] = await Promise.all([listClaudeAccounts(bot.ownerId, agent), bot.projectIds && projectAccess(bot)]);
    return accounts.map(({ name, is_default, state, until, problem, last_used_at, projects }) => ({
      name, is_default, state, out_of_limit_until: until, problem, last_used_at,
      projects: own ? projects.filter((name) => own.some(({ project }) => project === name)) : projects,
    }));
  }

  return {
    list,

    async add(bot: BotIdentity, name: string, token: string) {
      mayChange(bot);
      await accountWork(addClaudeAccount(bot.ownerId, name, token, agent));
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
      await accountWork(chooseClaudeAccount(bot.ownerId, { project: id }, chosen && chosen.id, agent));
      return list(bot);
    },
  };
}

export const botClaudeAccounts = accountsOf("claude");
export const botOpenCodeAccounts = accountsOf("opencode");
