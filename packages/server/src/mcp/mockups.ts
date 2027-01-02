import "server-only";
import type { MockupInput } from "../mockups/input";
import { deleteMockup, MockupError, presentList, presentMockup, saveMockup } from "../mockups/store";
import type { BotIdentity } from "../tokens/authenticate";
import { ToolError } from "./errors";
import { findProject } from "./threads";

async function translated<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof MockupError) throw new ToolError(error.code, error.message);
    throw error;
  }
}

// The mockups of the projects that a bot reaches, whoever made them.
export const botMockups = {
  async save(bot: BotIdentity, name: string, threadId: string | undefined, input: MockupInput) {
    const project = await findProject(bot, name);
    return { project: project.name, ...(await translated(saveMockup(bot, project.id, { clientId: bot.id, threadId: threadId ?? null }, input))) };
  },

  async list(bot: BotIdentity, name?: string, planId?: string) {
    return presentList(bot, { projectId: name && (await findProject(bot, name)).id, planId });
  },

  async get(bot: BotIdentity, name: string, slug: string, version?: number) {
    return translated(presentMockup(bot, { projectId: (await findProject(bot, name)).id, slug }, version));
  },

  async delete(bot: BotIdentity, name: string, slug: string) {
    return deleteMockup(bot, { projectId: (await findProject(bot, name)).id, slug });
  },
};
