"use client";

import type { ThreadPart } from "@anvil/protocol";
import { MessageList } from "@anvil/ui/message-list";
import { Check, Clock, TriangleAlert, type LucideIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useThreads } from "../../thread-store";
import { continueWith } from "../thread-actions";
import { duration } from "../format";
import { ThreadComposer, type Draft } from "../thread-composer";
import { When } from "../when";
import type { ThreadView } from "./load";
import { turnMessage, withSent, type ThreadMessage } from "./messages";

const LIVE_MS = 500;

type Delivery = NonNullable<NonNullable<ThreadMessage["metadata"]>["delivery"]>;

const deliveries: Record<Delivery, [LucideIcon, string]> = {
  sending: [Clock, "Sending"],
  waiting: [Clock, "Waiting, not read yet"],
  delivered: [Check, "Delivered"],
  undelivered: [TriangleAlert, "Not delivered"],
};

function DeliveryState({ state }: { state: Delivery }) {
  const [Icon, words] = deliveries[state];
  return (
    <span className="whitespace-nowrap">
      <Icon aria-hidden className="mr-1 inline size-3 align-[-0.125em]" />
      {words}
    </span>
  );
}

type Live = { version: number; parts: ThreadPart[] };

const settledUntil = (parts: ThreadPart[]) => {
  const open = parts.findIndex((part) => part.type === "dynamic-tool" && part.state === "input-available");
  return Math.max(0, Math.min(open === -1 ? Infinity : open, parts.length - 1));
};

export function Conversation({ view, onStop, children }: { view: ThreadView; onStop: () => void; children?: ReactNode }) {
  const { id: threadId, state_version: version, state, startSeconds, model } = view.thread;
  const { load, act } = useThreads();
  const [live, setLive] = useState<Live>({ version: 0, parts: [] });
  const [sent, setSent] = useState<{ after: number; message: string }>();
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
      if (next && next.version !== version) void load(threadId);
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
  }, [threadId, version, working, load]);

  const turns = view.messages.filter(({ id }) => live.version !== version || id !== String(version));
  if (live.version === version && live.parts.length) turns.push(turnMessage(version, live.parts));
  const { placed, left } = withSent(turns, view.sent);
  const messages = [...placed, ...left];
  // Shown at once, until the message itself is in the view.
  const sending = sent?.after === view.sent.length;
  if (sending) {
    messages.push({ id: "sent", role: "user", metadata: { delivery: "sending" }, parts: [{ type: "text", text: sent.message }] });
  }
  const answering = state === "running" && placed.at(-1)?.role === "assistant";

  async function send(draft: Draft) {
    setSent({ after: view.sent.length, message: draft.message });
    const change = working ? {} : ({ state: "queued", failure: null } as const);
    const result = await act(threadId, change, () => continueWith(threadId, draft));
    setSent(undefined);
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
            {metadata?.at && metadata.delivery && ", "}
            {metadata?.delivery && <DeliveryState state={metadata.delivery} />}
            {metadata?.ms && `Worked for ${duration(metadata.ms)}`}
          </>
        )}
        status={answering ? "streaming" : working || sending ? "submitted" : "ready"}
      />
      <div className="mx-auto grid w-full max-w-200 gap-2 px-4 pb-[max(--spacing(4),env(safe-area-inset-bottom))]">
        {children}
        {state !== "canceled" && state !== "waiting" && (
          <ThreadComposer
            label={working ? "Write to Claude while it works" : "Ask for a follow-up"}
            model={model}
            onSend={send}
            onStop={working ? onStop : undefined}
          />
        )}
      </div>
    </>
  );
}
