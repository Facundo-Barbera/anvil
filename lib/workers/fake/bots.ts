import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { BotTokens, Delegations } from "@/lib/contracts/pr4";

const bots = z.array(
  z.strictObject({
    id: z.string().min(1),
    name: z.string().min(1),
    token_sha256: z.string().regex(/^[0-9a-f]{64}$/),
    expires_at: z.iso.datetime(),
    can_approve: z.boolean().default(false),
  }),
);

export function fakeBots(config: string | undefined): { tokens: BotTokens; delegations: Delegations } {
  const known = bots.parse(JSON.parse(config || "[]"));

  return {
    tokens: {
      async verify(token) {
        const hash = createHash("sha256").update(token).digest();
        const bot = known.find((candidate) => timingSafeEqual(Buffer.from(candidate.token_sha256, "hex"), hash));
        if (!bot || Date.parse(bot.expires_at) <= Date.now()) return null;
        return { id: bot.id, name: bot.name };
      },
    },
    delegations: {
      async find(botId) {
        const bot = known.find((candidate) => candidate.id === botId);
        return bot?.can_approve ? { id: `dlg_${bot.id}`, onBehalfOf: "owner" } : null;
      },
    },
  };
}
