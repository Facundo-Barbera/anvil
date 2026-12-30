"use client";

import type { Model, ThreadPart } from "@anvil/protocol";
import { MessageList } from "@anvil/ui/message-list";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import type { ThreadState } from "@/lib/threads/types";
import { continueWith, stopThread } from "../thread-actions";
import { duration } from "../format";
import { ThreadComposer, type Draft } from "../thread-composer";
import { When } from "../when";
import { turnMessage, type ThreadMessage } from "./messages";

const LIVE_MS = 500;

type Props = {
  threadId: string;
  version: number;
  state: ThreadState;
  startSeconds: number | null;
  messages: ThreadMessage[];
  model?: Model;
  children?: ReactNode;
};

type Live = { version: number; parts: ThreadPart[] };

const settledUntil = (parts: ThreadPart[]) => {
  const open = parts.findIndex((part) => part.type === "dynamic-tool" && part.state === "input-available");
  return Math.max(0, Math.min(open === -1 ? Infinity : open, parts.length - 1));
};

export function Conversation({ threadId, version, state, startSeconds, messages: saved, model, children }: Props) {
  const router = useRouter();
  const [live, setLive] = useState<Live>({ version: 0, parts: [] });
  const [sent, setSent] = useState<{ version: number; message: string }>();
  const working = state === "queued" || state === "running";

  useEffect(() => {
    if (!working) return;
    let parts: ThreadPart[] = [];
    let timer: ReturnType<typeof setTimeout>;
    let over = false;
    async function look() {
      const next: Live | null = document.hidden
        ? null
        : await fetch(`/api/threads/${encodeURIComponent(threadId)}/live?from=${settledUntil(parts)}`, { cache: "no-store" })
            .then((response) => (response.ok ? response.json() : null))
            .catch(() => null);
      if (over) return;
      if (next && next.version !== version) router.refresh();
      else if (next?.parts.length) {
        parts = [...parts.slice(0, settledUntil(parts)), ...next.parts];
        setLive({ version, parts });
      }
      timer = setTimeout(look, LIVE_MS);
    }
    void look();
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }, [threadId, version, working, router]);

  const messages = saved.filter(({ id }) => live.version !== version || id !== String(version));
  if (live.version === version && live.parts.length) messages.push(turnMessage(version, live.parts));
  const sending = sent?.version === version;
  if (sending) messages.push({ id: "sent", role: "user", parts: [{ type: "text", text: sent.message }] });
  const answering = state === "running" && messages.at(-1)?.role === "assistant";

  async function send(draft: Draft) {
    setSent({ version, message: draft.message });
    const result = await continueWith(threadId, version, draft).catch(() => ({
      error: "anvil could not be reached. Your message is still here, so try again.",
    }));
    if (result.error) setSent(undefined);
    return result;
  }

  return (
    <>
      <MessageList
        assistant="Claude"
        waiting={startSeconds === null ? undefined : `Starting the machine, about ${startSeconds} s`}
        className="flex-1"
        messages={messages}
        footer={({ metadata }) => (
          <>
            {metadata?.author}
            {metadata?.at && <When at={metadata.at} show="clock" />}
            {metadata?.ms && `Worked for ${duration(metadata.ms)}`}
          </>
        )}
        status={answering ? "streaming" : working || sending ? "submitted" : "ready"}
      />
      <div className="mx-auto grid w-full max-w-200 gap-2 px-4 pb-[max(--spacing(4),env(safe-area-inset-bottom))]">
        {children}
        {state !== "canceled" && state !== "waiting" && (
          <ThreadComposer
            label="Ask for a follow-up"
            model={model}
            onSend={send}
            onStop={working ? () => void stopThread(threadId) : undefined}
          />
        )}
      </div>
    </>
  );
}
