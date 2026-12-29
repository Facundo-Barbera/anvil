import type { UIMessage } from "ai/ui";
import type { ThreadDetail } from "@/lib/contracts/pr7";

export type ThreadMessage = UIMessage<{ author?: string } | undefined>;

export function messagesOf({ history, prompt }: ThreadDetail): ThreadMessage[] {
  return history.flatMap(({ action, detail, by, state_version }) => {
    const texts: Partial<Record<typeof action, unknown>> = {
      create: prompt,
      reply: detail.message,
      ask: detail.question,
      finish: detail.response,
    };
    const text = texts[action];
    if (typeof text !== "string") return [];
    return [
      {
        id: String(state_version),
        role: by ? "user" : "assistant",
        metadata: by ? { author: by } : undefined,
        parts: [{ type: "text", text }],
      },
    ];
  });
}
