"use client";

import { agentNames, readChoice, type StoredSetup, type ThreadPart } from "@anvil/protocol";
import { ChatFoot } from "@anvil/ui/chat-page";
import { MessageList } from "@anvil/ui/message-list";
import { Notice } from "@anvil/ui/notice";
import { QuoteButton } from "@anvil/ui/quote";
import { UndoBar } from "@anvil/ui/undo";
import { Check, Clock, TriangleAlert, type LucideIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import type { ShownSetup } from "@anvil/server/setup";
import { errand } from "../../ask";
import { composer, quoteInto, remember, reviewOf, writeIn, writeNextIn } from "../../drafts";
import { offeredBy } from "../../account-choice";
import { useGoing } from "../../going";
import { useLook } from "../../look";
import { SetupProgress, SetupSummary } from "../../setup-progress";
import { useThreads } from "../../thread-store";
import { duration } from "../format";
import { changeOf } from "../place";
import { deliver, outgoing, ThreadComposer, type Written } from "../thread-composer";
import { When } from "../when";
import type { ThreadView } from "./load";
import { turnMessage, withSent, type ThreadMessage } from "./messages";
import { Unread } from "./unread";

// As often as a worker sends something new, while it does. What begins after a rest shows within the second one.
const LIVE_MS = 1_000;
const QUIET_MS = 1_500;

type Delivery = NonNullable<NonNullable<ThreadMessage["metadata"]>["delivery"]>;

const deliveries: Record<Delivery, [LucideIcon, string]> = {
  sending: [Clock, "Sending"],
  waiting: [Clock, "Waiting, not read yet"],
  removing: [Clock, "Removing, if the agent did not read it yet"],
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

type ConversationProps = { view: ThreadView; setup: ShownSetup | null; onSetup: (setup: StoredSetup) => void; error?: string; onStop: () => void; children?: ReactNode };

export function Conversation({ view, setup, onSetup, error: refusal, onStop, children }: ConversationProps) {
  const { id: threadId, state_version: version, state, noRoom, outOfLimit, choice } = view.thread;
  const name = agentNames[choice.agent];
  const { refused, load, act, moved } = useThreads();
  const { go } = useGoing();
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
            if (look.setup) onSetup(look.setup);
            if (look.version === version && look.parts?.length) {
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
  const arrived = new Set(view.thread.sent.map(({ idempotency_key }) => idempotency_key));
  const sending = leaving.filter(({ key }) => !arrived.has(key));
  const canceled = state === "canceled";
  const unread = [...(canceled ? [] : left), ...sending.map((written) => outgoing(written.key, written))];
  const messages = canceled ? [...placed, ...left] : placed;
  const answering = state === "running" && placed.at(-1)?.role === "assistant";

  // A start belongs to the turn it was for, whose answer has the next version as its id. Until there is an answer it is at the end.
  const answerId = view.thread.setup && String(view.thread.setup.version + 1);
  const isOver = !setup || setup.state === "done" || !(state === "queued" || (state === "running" && setup.state === "running"));
  const summary = setup && isOver && <SetupSummary setup={setup} />;
  const isAbove = placed.some(({ id, role }) => role === "assistant" && id === answerId);

  async function send(written: Written) {
    const key = crypto.randomUUID();
    remember(threadId, written.message);
    setLeaving((current) => [...current, { ...written, key }]);
    const change = {
      // A message brings a thread back, wherever it was.
      ...changeOf(view.thread, { settled: false, snoozed_until: null }),
      lastAt: new Date().toISOString(),
      choice: readChoice(written) ?? choice,
      ...(working ? {} : ({ state: "queued", stopped: false, failure: null, unread: false } as const)),
    };
    const { error } = await act(threadId, change, deliver(written, (draft) => errand(threadId, { action: "send", key, ...draft }, key)));
    setLeaving((current) => current.filter((item) => item.key !== key));
    return { error };
  }

  // A thread whose plan waits takes no messages, so there it goes into the comment of the review.
  function quote(text: string) {
    if (state !== "waiting") {
      quoteInto(threadId, text);
      return writeIn(composer);
    }
    const place = reviewOf(threadId, view.thread.latestPlan);
    quoteInto(place, text);
    writeNextIn(place);
    go(`/plans/${threadId}`);
  }

  const about = ({ metadata }: ThreadMessage) => (
    <>
      {metadata?.author}
      {metadata?.at && <When at={metadata.at} show="clock" />}
      {metadata?.at && metadata.delivery && ", "}
      {metadata?.delivery && <DeliveryState state={metadata.delivery} />}
      {[metadata?.ms && `Worked for ${duration(metadata.ms)}`, metadata?.used].filter(Boolean).join(", ")}
    </>
  );

  return (
    <>
      {!canceled && <QuoteButton onQuote={quote} />}
      <MessageList
        assistant={name}
        waiting={!stored ? "Starting the thread" : state === "queued" ? "Waiting for a machine to take it" : undefined}
        progress={
          setup && !isOver && !outOfLimit ? (
            <SetupProgress setup={setup} again={setup.state === "failed" && !noRoom ? "It starts again within about a minute, 3 times at most." : undefined} />
          ) : undefined
        }
        above={({ id }) => id === answerId && summary}
        messages={messages}
        footer={about}
        status={answering ? "streaming" : (working || sending.length) && !refused[threadId] ? "submitted" : "ready"}
      >
        {!isAbove && summary}
        {children}
      </MessageList>
      <ChatFoot>
        <UndoBar done={moved} className="desk:group-data-[sidebar=open]/shell:hidden" />
        {refusal && <Notice kind="error" title={refusal} />}
        <Unread thread={view.thread} messages={unread} about={about} />
        {!canceled && state !== "waiting" && (
          <ThreadComposer
            place={threadId}
            // Whoever just sent the first message with a keyboard goes on writing. A finger would open its keyboard over the thread.
            autoFocus={!stored && matchMedia("(pointer: fine)").matches}
            label={working ? `Write to ${name} while it works` : "Ask for a follow-up"}
            // Both fit beside the buttons of the narrowest phone.
            placeholder={working ? "Write more" : "Ask a follow-up"}
            choice={choice}
            noCredits={view.thread.claude?.no_usage_credits}
            offered={offeredBy(view.accounts, view.accounts.accounts.find((account) => account.id === view.thread.claude?.id))}
            onSend={send}
            onStop={working ? onStop : undefined}
          />
        )}
      </ChatFoot>
    </>
  );
}
