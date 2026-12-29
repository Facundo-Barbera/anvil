"use client";

import { getToolName, isToolUIPart, type ChatStatus, type UIMessage } from "ai/ui";
import {
  ArrowDown,
  Bot,
  Check,
  CircleHelp,
  CircleX,
  Clock,
  ExternalLink,
  File,
  LoaderCircle,
  User,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import { Disclosure } from "./disclosure";
import { Markdown } from "./markdown";
import { StatusBadge } from "./status-badge";

type Part = UIMessage["parts"][number];
type ToolPart = Extract<Part, { toolCallId: string }>;
type ToolState = [LucideIcon, string, ComponentProps<typeof StatusBadge>["tone"]];

const toolStates: Record<ToolPart["state"], ToolState> = {
  "input-streaming": [Clock, "Preparing", "pending"],
  "input-available": [Wrench, "Running", "neutral"],
  "approval-requested": [CircleHelp, "Needs approval", "attention"],
  "approval-responded": [Clock, "Answered", "pending"],
  "output-available": [Check, "Done", "neutral"],
  "output-error": [CircleX, "Failed", "problem"],
  "output-denied": [CircleX, "Not allowed", "closed"],
};

const toText = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value, null, 2));

function ToolCall({ part }: { part: ToolPart }) {
  const [icon, word, tone] = toolStates[part.state];
  const blocks = [
    ["Input", part.input],
    ["Result", part.output],
    ["Error", part.errorText],
  ] as const;
  return (
    <Disclosure
      title={part.title ?? getToolName(part)}
      badge={
        <StatusBadge icon={icon} tone={tone}>
          {word}
        </StatusBadge>
      }
    >
      {blocks
        .filter(([, value]) => value !== undefined)
        .map(([label, value]) => (
          <div key={label} className="grid gap-1">
            <span className="text-sm text-muted-foreground">{label}</span>
            <pre className="max-h-64 overflow-auto text-sm whitespace-pre-wrap wrap-anywhere">{toText(value)}</pre>
          </div>
        ))}
    </Disclosure>
  );
}

function MessagePart({ part, live, mine }: { part: Part; live: boolean; mine: boolean }) {
  if (isToolUIPart(part)) return <ToolCall part={part} />;
  if (part.type === "text")
    return mine ? (
      <p className="max-w-[76ch] whitespace-pre-wrap wrap-anywhere">{part.text}</p>
    ) : (
      <Markdown>{part.text}</Markdown>
    );
  if (part.type === "reasoning")
    return (
      <Disclosure title={live ? "Thinking" : "Thoughts"} border="dashed">
        <p className="whitespace-pre-wrap wrap-anywhere">{part.text}</p>
      </Disclosure>
    );
  if (part.type === "file" || part.type === "source-url") {
    const isFile = part.type === "file";
    const Icon = isFile ? File : ExternalLink;
    return (
      <a href={part.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 wrap-anywhere">
        <Icon aria-hidden className="size-4 shrink-0" />
        {isFile ? (part.filename ?? "Open file") : (part.title ?? part.url)}
      </a>
    );
  }
  return null;
}

type MessageListProps = {
  messages: UIMessage<{ author?: string } | undefined>[];
  status: ChatStatus;
  assistant: string;
  waiting?: string;
  className?: string;
};

export function MessageList({ messages, status, assistant, waiting = `Waiting for ${assistant}`, className }: MessageListProps) {
  const log = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(true);
  const toEnd = () => log.current?.scrollTo({ top: log.current.scrollHeight });

  useLayoutEffect(() => {
    if (atEnd) toEnd();
  }, [messages, status, atEnd]);

  useLayoutEffect(() => {
    if (status === "submitted") toEnd();
  }, [status]);

  return (
    <div className={cn("relative grid min-h-0 grid-rows-[minmax(0,1fr)]", className)}>
      <div
        ref={log}
        role="log"
        aria-label="Conversation"
        aria-busy={status === "streaming"}
        tabIndex={0}
        onScroll={({ currentTarget: { scrollHeight, scrollTop, clientHeight } }) =>
          setAtEnd(scrollHeight - scrollTop - clientHeight < 48)
        }
        className="relative grid min-h-0 content-start gap-6 overflow-y-auto p-4"
      >
        {messages
          .filter(({ role }) => role !== "system")
          .map(({ id, role, parts, metadata }) => {
            const mine = role === "user";
            const Icon = mine ? User : Bot;
            const streaming = status === "streaming" && id === messages.at(-1)?.id;
            return (
              <article key={id} className={cn("grid gap-2 *:min-w-0", mine && "rounded-lg border border-input bg-card p-4")}>
                <strong className="flex items-center gap-2">
                  <Icon aria-hidden className="size-4 shrink-0" />
                  {mine ? (metadata?.author ?? "You") : assistant}
                </strong>
                {parts.map((part, index) => (
                  <MessagePart key={index} part={part} mine={mine} live={streaming && index === parts.length - 1} />
                ))}
              </article>
            );
          })}
        <p role="status" className="flex items-center gap-2 text-muted-foreground empty:hidden">
          {(status === "submitted" || status === "streaming") && (
            <>
              <LoaderCircle aria-hidden className="size-4 motion-safe:animate-spin" />
              {status === "submitted" ? waiting : `${assistant} is answering`}
            </>
          )}
        </p>
      </div>
      {!atEnd && (
        <Button onClick={toEnd} className="absolute bottom-2 left-1/2 -translate-x-1/2">
          <ArrowDown aria-hidden />
          Latest message
        </Button>
      )}
    </div>
  );
}
