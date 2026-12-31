"use client";

import type { ThreadPart } from "@anvil/protocol";
import { ChatFoot } from "@anvil/ui/chat-page";
import { MessageList } from "@anvil/ui/message-list";
import { Notice } from "@anvil/ui/notice";
import { UndoBar } from "@anvil/ui/undo";
import { Check, Clock, TriangleAlert, type LucideIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { errand } from "../../ask";
import { useLook } from "../../look";
import { useThreads } from "../../thread-store";
import { duration } from "../format";
import { changeOf } from "../place";
import { deliver, outgoing, ThreadComposer, type Written } from "../thread-composer";
import { When } from "../when";
import type { ThreadView } from "./load";
import { turnMessage, withSent, type ThreadMessage } from "./messages";

// As often as a worker sends something new, while it does. What begins after a rest shows within the second one.
const LIVE_MS = 1_000;
const QUIET_MS = 1_500;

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

type Live = { version: number; parts: ThreadPart[]; seen?: string };

const settledUntil = (parts: ThreadPart[]) => {
  const open = parts.findIndex((part) => part.type === "dynamic-tool" && part.state === "input-available");
  return Math.max(0, Math.min(open === -1 ? Infinity : open, parts.length - 1));
};

type ConversationProps = { view: ThreadView; error?: string; onStop: () => void; children?: ReactNode };

export function Conversation({ view, error: refusal, onStop, children }: ConversationProps) {
  const { id: threadId, state_version: version, state, startSeconds, choice } = view.thread;
  const { refused, load, act, moved } = useThreads();
  const [live, setLive] = useState<Live>({ version: 0, parts: [] });
  const [leaving, setLeaving] = useState<(Written & { key: string })[]>([]);
  const working = state === "queued" || state === "running";
  const stored = version > 0;

  // What came with the last answer, so that the next question starts from there.
  const got = useRef<Live>({ version: 0, parts: [] });
  const streams = useRef(false);
  useLook(
    working && stored
      ? {
          pace: () => (streams.current ? LIVE_MS : QUIET_MS),
          ask: () => {
            const { parts, seen } = got.current.version === version ? got.current : { parts: [], seen: undefined };
            return { thread: threadId, turn: version, from: settledUntil(parts), ...(seen && { seen }) };
          },
          hear: (look, asked) => {
            streams.current = Boolean(look?.parts?.length);
            if (!look || asked.thread !== threadId || asked.turn !== version) return;
            if (look.version !== version) void load(threadId);
            else if (look.parts?.length) {
              const before = got.current.version === version ? got.current.parts : [];
              got.current = { version, parts: [...before.slice(0, asked.from), ...look.parts], seen: look.seen };
              setLive(got.current);
            }
          },
        }
      : null,
  );

  const turns = view.messages.filter(({ id }) => live.version !== version || id !== String(version));
  if (live.version === version && live.parts.length) turns.push(turnMessage(version, live.parts));
  const { placed, left } = withSent(turns, view.sent);
  // Shown at once, until the message itself is in the view.
  const arrived = new Set(view.sent.map(({ metadata }) => metadata?.key));
  const sending = leaving.filter(({ key }) => !arrived.has(key));
  const messages = [...placed, ...left, ...sending.map((written) => outgoing(written.key, written))];
  const answering = state === "running" && placed.at(-1)?.role === "assistant";

  async function send(written: Written) {
    const key = crypto.randomUUID();
    setLeaving((current) => [...current, { ...written, key }]);
    const change = {
      // A message brings a thread back, wherever it was.
      ...changeOf(view.thread, { settled: false, snoozed_until: null }),
      lastAt: new Date().toISOString(),
      choice: { model: written.model, effort: written.effort, fast: written.fast },
      ...(working ? {} : ({ state: "queued", stopped: false, failure: null, unread: false } as const)),
    };
    const { error } = await act(threadId, change, deliver(written, (draft) => errand(threadId, { action: "send", key, ...draft }, key)));
    setLeaving((current) => current.filter((item) => item.key !== key));
    return { error };
  }

  return (
    <>
      <MessageList
        assistant="Claude"
        waiting={!stored ? "Starting the thread" : startSeconds === null ? undefined : `Starting the machine, about ${startSeconds} s`}
        messages={messages}
        footer={({ metadata }) => (
          <>
            {metadata?.author}
            {metadata?.at && <When at={metadata.at} show="clock" />}
            {metadata?.at && metadata.delivery && ", "}
            {metadata?.delivery && <DeliveryState state={metadata.delivery} />}
            {[metadata?.ms && `Worked for ${duration(metadata.ms)}`, metadata?.used].filter(Boolean).join(", ")}
          </>
        )}
        status={answering ? "streaming" : (working || sending.length) && !refused[threadId] ? "submitted" : "ready"}
      >
        {children}
      </MessageList>
      <ChatFoot>
        <UndoBar done={moved} className="desk:group-data-[sidebar=open]/shell:hidden" />
        {refusal && <Notice kind="error" title={refusal} />}
        {state !== "canceled" && state !== "waiting" && (
          <ThreadComposer
            place={threadId}
            // Whoever just sent the first message with a keyboard goes on writing. A finger would open its keyboard over the thread.
            autoFocus={!stored && matchMedia("(pointer: fine)").matches}
            label={working ? "Write to Claude while it works" : "Ask for a follow-up"}
            // Both fit beside the buttons of the narrowest phone.
            placeholder={working ? "Write more" : "Ask a follow-up"}
            choice={choice}
            onSend={send}
            onStop={working ? onStop : undefined}
          />
        )}
      </ChatFoot>
    </>
  );
}
