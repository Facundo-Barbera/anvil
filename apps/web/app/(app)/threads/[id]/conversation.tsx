"use client";

import type { ThreadPart } from "@anvil/protocol";
import { ChatFoot } from "@anvil/ui/chat-page";
import { MessageList } from "@anvil/ui/message-list";
import { Notice } from "@anvil/ui/notice";
import { Check, Clock, TriangleAlert, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useThreads } from "../../thread-store";
import { continueWith } from "../thread-actions";
import { duration } from "../format";
import { deliver, outgoing, ThreadComposer, type Written } from "../thread-composer";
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

type ConversationProps = { view: ThreadView; error?: string; onStop: () => void; children?: ReactNode };

export function Conversation({ view, error: refusal, onStop, children }: ConversationProps) {
  const { id: threadId, state_version: version, state, startSeconds, model } = view.thread;
  const { load, act } = useThreads();
  const [live, setLive] = useState<Live>({ version: 0, parts: [] });
  const [leaving, setLeaving] = useState<(Written & { key: string })[]>([]);
  const last = useRef<Promise<unknown>>(Promise.resolve());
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
  // Shown at once, until the message itself is in the view.
  const arrived = new Set(view.sent.map(({ metadata }) => metadata?.key));
  const sending = leaving.filter(({ key }) => !arrived.has(key));
  const messages = [...placed, ...left, ...sending.map((written) => outgoing(written.key, written))];
  const answering = state === "running" && placed.at(-1)?.role === "assistant";

  // Messages leave in the order they were written.
  async function send(written: Written) {
    const key = crypto.randomUUID();
    const before = last.current;
    setLeaving((current) => [...current, { ...written, key }]);
    const change = working ? {} : ({ state: "queued", stopped: false, failure: null } as const);
    const result = act(threadId, change, async () => {
      await before;
      return deliver(written, (draft) => continueWith(threadId, draft, key));
    });
    last.current = result;
    const { error } = await result;
    setLeaving((current) => current.filter((item) => item.key !== key));
    return { error };
  }

  return (
    <>
      <MessageList
        assistant="Claude"
        waiting={startSeconds === null ? undefined : `Starting the machine, about ${startSeconds} s`}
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
        status={answering ? "streaming" : working || sending.length ? "submitted" : "ready"}
      >
        {children}
      </MessageList>
      <ChatFoot>
        {refusal && <Notice kind="error" title={refusal} />}
        {state !== "canceled" && state !== "waiting" && (
          <ThreadComposer
            place={threadId}
            label={working ? "Write to Claude while it works" : "Ask for a follow-up"}
            placeholder={working ? "Write to Claude" : undefined}
            model={model}
            onSend={send}
            onStop={working ? onStop : undefined}
          />
        )}
      </ChatFoot>
    </>
  );
}
