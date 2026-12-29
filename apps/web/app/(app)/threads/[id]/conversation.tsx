"use client";

import { useChat } from "@ai-sdk/react";
import { Composer } from "@anvil/ui/composer";
import { MessageList } from "@anvil/ui/message-list";
import { DefaultChatTransport } from "ai/ui";
import { useRouter } from "next/navigation";
import type { ThreadMessage } from "./messages";

type Props = {
  threadId: string;
  stateVersion: number;
  messages: ThreadMessage[];
  working: boolean;
  reply?: { label: string; send: string };
};

export function Conversation({ threadId, stateVersion, messages: saved, working, reply }: Props) {
  const router = useRouter();
  const { messages, status, error, sendMessage, regenerate } = useChat<ThreadMessage>({
    id: threadId,
    messages: saved,
    transport: new DefaultChatTransport({
      api: `/api/threads/${encodeURIComponent(threadId)}/chat`,
      prepareSendMessagesRequest: ({ messages: sent }) => ({
        body: {
          message: sent.at(-1)?.parts.map((part) => (part.type === "text" ? part.text : "")).join(""),
          state_version: stateVersion,
        },
      }),
    }),
    onFinish: ({ isError }) => {
      if (!isError) router.refresh();
    },
  });

  return (
    <>
      <MessageList
        assistant="Claude"
        className="max-h-160"
        messages={messages}
        status={working && status === "ready" ? "submitted" : status}
        error={error?.message}
        onRetry={() => void regenerate()}
      />
      {reply && (
        <Composer
          label={reply.label}
          sendLabel={reply.send}
          status={status}
          onSend={(text) => void sendMessage({ text })}
        />
      )}
    </>
  );
}
