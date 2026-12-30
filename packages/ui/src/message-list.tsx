"use client";

import { isToolUIPart, type ChatStatus, type UIMessage } from "ai/ui";
import { ArrowDown, File, LoaderCircle } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import { Markdown } from "./markdown";
import { ToolCalls, type ToolPart } from "./tool-call";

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
  if (part.type !== "file") return null;
  const name = (
    <>
      <File aria-hidden className="size-4 shrink-0" />
      {part.filename ?? "Open file"}
    </>
  );
  const look = "inline-flex items-center gap-2 text-sm wrap-anywhere";
  // A file that is still on its way has no address yet.
  return part.url ? (
    <a href={part.url} target="_blank" rel="noreferrer" className={look}>
      {name}
    </a>
  ) : (
    <span className={look}>{name}</span>
  );
}

type MessageListProps<Message> = {
  messages: Message[];
  footer?: (message: Message) => ReactNode;
  status: ChatStatus;
  assistant: string;
  waiting?: string;
};

export function MessageList<Message extends UIMessage>({
  messages,
  footer,
  status,
  assistant,
  waiting = `Waiting for ${assistant}`,
}: MessageListProps<Message>) {
  const log = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(true);
  const answer = messages.findLast(({ role }) => role === "assistant")?.id;
  const mine = messages.filter(({ role }) => role === "user").length;
  const toEnd = () => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  };

  useLayoutEffect(() => {
    if (atEnd) toEnd();
  }, [messages, status, atEnd]);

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
        onScroll={({ currentTarget: { scrollHeight, scrollTop, clientHeight } }) =>
          setAtEnd(scrollHeight - scrollTop - clientHeight < 48)
        }
        className="relative grid min-h-0 flex-1 content-start gap-8 overflow-y-auto px-4 pt-6 pb-4 outline-offset-[-2px]"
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
                <div className={cn("grid max-w-full gap-4 *:min-w-0", asked && "gap-2 rounded-lg bg-tint px-4 py-2 md:max-w-[85%]")}>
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
      </div>
      {/* Always as high, so that the way back to the end never covers the conversation or moves it. */}
      <div className="mx-auto flex h-10 w-full max-w-184 shrink-0 items-center justify-between gap-2 px-4 max-md:h-11">
        <p role="status" className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
          {(status === "submitted" || status === "streaming") && (
            <>
              <LoaderCircle aria-hidden className="size-4 shrink-0 motion-safe:animate-spin" />
              <span className="truncate">{status === "submitted" ? waiting : `${assistant} is working`}</span>
            </>
          )}
        </p>
        {!atEnd && (
          <Button variant="ghost" onClick={toEnd}>
            <ArrowDown aria-hidden />
            Latest message
          </Button>
        )}
      </div>
    </>
  );
}
