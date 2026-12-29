import type { UIMessage } from "ai/ui";
import type { ThreadDetail } from "@/lib/delegation/sources";

export type ThreadMessage = UIMessage<{ author?: string } | undefined>;

export function messagesOf({ history, prompt }: ThreadDetail): ThreadMessage[] {
  return history.flatMap(({ action, detail, by, state_version }) => {
    const texts: Partial<Record<typeof action, unknown>> = {
      create: prompt,
      reply: detail.message,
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
