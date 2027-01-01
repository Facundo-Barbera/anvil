import "server-only";
import type { BotIdentity } from "@/lib/tokens/authenticate";
import { listWebhooks } from "@/lib/webhooks/deliver";
import { publicAddresses } from "@/lib/webhooks/address";
import { allowedHosts, isAllowedUrl, listEndpoints, removeEndpoint, replaceSecret, saveEndpoint } from "@/lib/webhooks/endpoints";
import { canSeal } from "@/lib/webhooks/seal";
import { adminClient } from "@/lib/supabase/admin";
import { ToolError } from "./errors";
import { needsEveryProject, reaches } from "./scope";

const notReady = () =>
  new ToolError(
    "webhooks_not_ready",
    "anvil cannot send webhooks yet. The owner has to set ANVIL_WEBHOOK_HOSTS and ANVIL_WEBHOOK_SEALING_KEY.",
  );

// Every endpoint of a bot gets all its events, so a token does not touch it while another one of the bot reaches further.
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
    needsEveryProject(bot, "use the webhooks of a bot that has another token for more projects");
  }
}

// The endpoint with that name or url. Without one it is the only endpoint of the bot.
async function find(bot: BotIdentity, webhook?: string) {
  const own = await listEndpoints([bot.id]);
  if (webhook) return own.find(({ name, url }) => name === webhook || url === webhook);
  if (own.length > 1) {
    throw new ToolError(
      "invalid_input",
      `You have ${own.length} webhook endpoints. Say which one in webhook: ${own.map(({ name, url }) => name ?? url).join(", ")}.`,
    );
  }
  return own.at(0);
}

export const botWebhooks = {
  async register(bot: BotIdentity, endpoint: { url: string; name?: string; authHeader?: string }) {
    const { url } = endpoint;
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
    const saved = await saveEndpoint(bot.id, endpoint);
    if (!saved) {
      throw new ToolError("invalid_input", "Another webhook endpoint of yours has that url or name. Remove it first, or register it with its own name.");
    }
    return saved;
  },

  async rotateSecret(bot: BotIdentity, webhook?: string) {
    await mayUse(bot);
    if (!canSeal()) throw notReady();
    const endpoint = await find(bot, webhook);
    const secret = endpoint && (await replaceSecret(bot.id, endpoint.id));
    if (!secret) throw new ToolError("not_found", "You have no such webhook endpoint. list_webhooks shows yours, and register_webhook adds one.");
    return secret;
  },

  async list(bot: BotIdentity) {
    await mayUse(bot);
    return listWebhooks([bot.id]);
  },

  async remove(bot: BotIdentity, webhook?: string) {
    await mayUse(bot);
    const endpoint = await find(bot, webhook);
    return endpoint ? removeEndpoint(bot.id, endpoint.id) : false;
  },
};
