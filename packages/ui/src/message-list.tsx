"use client";

import { isToolUIPart, type ChatStatus, type UIMessage } from "ai/ui";
import { ArrowDown, LoaderCircle } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "./components/ui/button";
import { cn } from "./lib/utils";
import { Markdown } from "./markdown";
import { quotable } from "./quote";
import { ToolCalls, type ToolPart } from "./tool-call";
import { FileName } from "./viewer";

type Part = UIMessage["parts"][number];

function blocksOf(parts: Part[]) {
  const blocks: (Part | ToolPart[])[] = [];
  for (const part of parts) {
    const last = blocks.at(-1);
    if (!isToolUIPart(part)) blocks.push(part);
    else if (Array.isArray(last)) last.push(part);
    else blocks.push([part]);
  }
  return blocks;
}

function MessagePart({ part, mine }: { part: Part; mine: boolean }) {
  if (part.type === "text") {
    return mine ? <p className="text-prose whitespace-pre-wrap wrap-anywhere">{part.text}</p> : <Markdown>{part.text}</Markdown>;
  }
  if (part.type !== "data-file") return null;
  return <FileName {...(part.data as { id?: string; name: string })} />;
}

type MessageListProps<Message> = {
  messages: Message[];
  footer?: (message: Message) => ReactNode;
  status: ChatStatus;
  assistant: string;
  waiting?: string;
  // Takes the place of the line that says who is waited for.
  progress?: ReactNode;
  // What belongs between a message and the one before.
  above?: (message: Message) => ReactNode;
  // What there is to say after the last message.
  children?: ReactNode;
};

export function MessageList<Message extends UIMessage>({
  messages,
  footer,
  status,
  assistant,
  waiting = `Waiting for ${assistant}`,
  progress,
  above,
  children,
}: MessageListProps<Message>) {
  const log = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(true);
  const stays = useRef(true);
  const height = useRef(0);
  const answer = messages.findLast(({ role }) => role === "assistant")?.id;
  const mine = messages.filter(({ role }) => role === "user").length;
  const toEnd = () => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  };

  useLayoutEffect(() => {
    if (atEnd) toEnd();
  }, [messages, status, atEnd]);

  // The keyboard of a phone, a longer draft or a turned screen leave less room. The end stays in sight.
  useEffect(() => {
    const watch = new ResizeObserver(([{ target }]) => {
      height.current = target.clientHeight;
      if (stays.current) toEnd();
    });
    watch.observe(log.current!);
    return () => watch.disconnect();
  }, []);

  // What a person sends is always shown to them.
  useLayoutEffect(toEnd, [mine]);

  return (
    <>
      <div
        ref={log}
        role="log"
        aria-label="Conversation"
        aria-busy={status === "streaming"}
        tabIndex={0}
        onScroll={({ currentTarget: { scrollHeight, scrollTop, clientHeight } }) => {
          // The space changed and not what a person looks at. The observer above follows in a moment.
          if (clientHeight !== height.current) return;
          stays.current = scrollHeight - scrollTop - clientHeight < 48;
          setAtEnd(stays.current);
        }}
        className="relative grid min-h-0 flex-1 content-start gap-8 overflow-y-auto overscroll-contain px-4 pt-6 pb-4 outline-offset-[-2px] phone:gap-6 phone:px-3 phone:pt-4 short:py-2"
      >
        {messages
          .filter(({ role }) => role !== "system")
          .map((message) => {
            const { id, role, parts } = message;
            const asked = role === "user";
            const streaming = status === "streaming" && id === answer;
            const blocks = blocksOf(parts);
            return (
              <article key={id} aria-label={asked ? "Request" : assistant} className={cn("mx-auto grid w-full max-w-176 gap-2 *:min-w-0", asked && "justify-items-end gap-1")}>
                {above?.(message)}
                <div {...(!asked && quotable)} className={cn("grid max-w-full gap-4 *:min-w-0", asked && "gap-2 rounded-lg bg-muted px-4 py-2 desk:max-w-[85%]")}>
                  {blocks.map((block, index) =>
                    Array.isArray(block) ? (
                      <ToolCalls key={index} parts={block} live={streaming && index === blocks.length - 1} />
                    ) : (
                      <MessagePart key={index} part={block} mine={asked} />
                    ),
                  )}
                </div>
                <div className="text-xs text-muted-foreground empty:hidden">{footer?.(message)}</div>
              </article>
            );
          })}
        <div className="mx-auto grid w-full max-w-176 gap-4 empty:hidden *:min-w-0">
          {progress}
          {!progress && (status === "submitted" || status === "streaming") && (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <LoaderCircle aria-hidden className="size-4 shrink-0 motion-safe:animate-spin" />
              {status === "submitted" ? waiting : `${assistant} is working`}
            </p>
          )}
          {children}
        </div>
      </div>
      {/* The way back to the end has its own place below the conversation, or beside it, so it never sits on what is written. */}
      {!atEnd && (
        <div className="mx-auto flex w-full max-w-184 shrink-0 justify-end px-4 phone:px-2 short:absolute short:bottom-1 short:left-0 short:w-auto short:p-0">
          <Button variant="ghost" onClick={toEnd} className="touch:min-w-11">
            <ArrowDown aria-hidden />
            <span className="short:sr-only">Latest message</span>
          </Button>
        </div>
      )}
    </>
  );
}
