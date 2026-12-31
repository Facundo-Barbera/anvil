import "server-only";
import type { BotIdentity } from "@/lib/tokens/authenticate";
import { listWebhooks } from "@/lib/webhooks/deliver";
import { publicAddresses } from "@/lib/webhooks/address";
import { allowedHosts, isAllowedUrl, removeEndpoint, replaceSecret, saveEndpoint } from "@/lib/webhooks/endpoints";
import { canSeal } from "@/lib/webhooks/seal";
import { adminClient } from "@/lib/supabase/admin";
import { ToolError } from "./errors";
import { needsEveryProject, reaches } from "./scope";

const notReady = () =>
  new ToolError(
    "webhooks_not_ready",
    "anvil cannot send webhooks yet. The owner has to set ANVIL_WEBHOOK_HOSTS and ANVIL_WEBHOOK_SEALING_KEY.",
  );

// A bot has one endpoint for all its events, so a token does not touch it while another one of the bot reaches further.
async function mayUse(bot: BotIdentity) {
  if (!bot.projectIds) return;
  const { data, error } = await adminClient()
    .from("client_tokens")
    .select("project_ids")
    .eq("client_id", bot.id)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .returns<{ project_ids: string[] | null }[]>();
  if (error) throw new Error(`Loading the tokens of the bot failed: ${error.code}`);
  if (data.some(({ project_ids }) => !project_ids?.every((id) => reaches(bot, id)))) {
    needsEveryProject(bot, "use the webhook of a bot that has another token for more projects");
  }
}

export const botWebhooks = {
  async register(bot: BotIdentity, url: string, authHeader?: string) {
    await mayUse(bot);
    const hosts = allowedHosts();
    if (!hosts.length || !canSeal()) throw notReady();
    if (!isAllowedUrl(url)) {
      throw new ToolError(
        "invalid_input",
        hosts.includes("*")
          ? "The url must start with https:// and carry no user name or password."
          : `The url must start with https:// and use one of these hosts: ${hosts.join(", ")}. The owner can add a host to ANVIL_WEBHOOK_HOSTS.`,
      );
    }
    if (!(await publicAddresses(url)).length) {
      throw new ToolError("invalid_input", "The host of the url does not resolve, or it has an internal address.");
    }
    return saveEndpoint(bot.id, url, authHeader);
  },

  async rotateSecret(bot: BotIdentity) {
    await mayUse(bot);
    if (!canSeal()) throw notReady();
    const secret = await replaceSecret(bot.id);
    if (!secret) throw new ToolError("not_found", "You have no webhook endpoint. Register one with register_webhook.");
    return secret;
  },

  async list(bot: BotIdentity) {
    await mayUse(bot);
    return (await listWebhooks()).filter(({ bot_id }) => bot_id === bot.id);
  },

  async remove(bot: BotIdentity) {
    await mayUse(bot);
    return removeEndpoint(bot.id);
  },
};
