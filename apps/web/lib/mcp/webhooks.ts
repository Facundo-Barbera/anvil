import "server-only";
import type { BotIdentity } from "@/lib/tokens/authenticate";
import { listWebhooks } from "@/lib/webhooks/deliver";
import { publicAddresses } from "@/lib/webhooks/address";
import { allowedHosts, isAllowedUrl, removeEndpoint, replaceSecret, saveEndpoint } from "@/lib/webhooks/endpoints";
import { canSeal } from "@/lib/webhooks/seal";
import { ToolError } from "./errors";

const notReady = () =>
  new ToolError(
    "webhooks_not_ready",
    "anvil cannot send webhooks yet. The owner has to set ANVIL_WEBHOOK_HOSTS and ANVIL_WEBHOOK_SEALING_KEY.",
  );

export const botWebhooks = {
  async register(bot: BotIdentity, url: string, authHeader?: string) {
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
    if (!canSeal()) throw notReady();
    const secret = await replaceSecret(bot.id);
    if (!secret) throw new ToolError("not_found", "You have no webhook endpoint. Register one with register_webhook.");
    return secret;
  },

  async list(bot: BotIdentity) {
    return (await listWebhooks()).filter(({ bot_id }) => bot_id === bot.id);
  },

  remove: (bot: BotIdentity) => removeEndpoint(bot.id),
};
