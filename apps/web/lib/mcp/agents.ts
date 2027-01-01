import "server-only";
import { ModelChoiceError, wantedAgent, type WantedAgent } from "@anvil/protocol";
import { listClaudeAccounts, offeredModels } from "@/lib/claude/accounts";
import { adminClient } from "@/lib/supabase/admin";
import { chooseAgentForProject } from "@/lib/threads/choice";
import type { BotIdentity } from "@/lib/tokens/authenticate";
import { ToolError } from "./errors";
import { needsEveryProject } from "./scope";
import { findProject } from "./threads";

export const botAgents = {
  async models(bot: BotIdentity) {
    const [offered, accounts] = await Promise.all([offeredModels(bot.ownerId), listClaudeAccounts(bot.ownerId, "opencode")]);
    return offered.flatMap(({ claude_account_id: id, models }) => {
      const account = accounts.find((account) => account.id === id);
      // One that was removed offers nothing.
      return id && !account ? [] : [{ opencode_account: account?.name ?? null, models }];
    });
  },

  async ofProject(bot: BotIdentity, name: string, wanted: WantedAgent & Required<Pick<WantedAgent, "agent">>) {
    needsEveryProject(bot, "change the agent of a project");
    const project = await findProject(bot, name);
    try {
      wantedAgent(wanted);
    } catch (error) {
      throw error instanceof ModelChoiceError ? new ToolError("invalid_input", error.message) : error;
    }
    await chooseAgentForProject(adminClient(), bot.ownerId, project.id, wanted);
    return { project: project.name, agent: wanted.agent, agent_model: wanted.agent_model ?? null };
  },
};
