import "server-only";
import { listSecrets, missingSecrets } from "@/lib/secrets";
import type { BotIdentity } from "@/lib/tokens/authenticate";
import { reaches } from "./scope";

// Names only. A value that a bot sent or got would stay in its conversation.
export async function botSecrets(bot: BotIdentity) {
  const [stored, missing] = await Promise.all([listSecrets(bot.ownerId), missingSecrets(bot.ownerId)]);
  return {
    secrets: stored
      .filter(({ project_id }) => project_id === null || reaches(bot, project_id))
      .map(({ name, project, updated_at }) => ({ name, project: project?.name ?? null, stored_at: updated_at })),
    missing: missing.filter(({ project_id }) => reaches(bot, project_id)).map(({ name, project }) => ({ name, project })),
  };
}
