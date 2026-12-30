"use client";

import { getToolName, isToolUIPart, type ChatStatus, type UIMessage } from "ai/ui";
import {
  ArrowDown,
  Check,
  ChevronRight,
  CircleX,
  Clock,
  File,
  LoaderCircle,
  Pencil,
  Search,
  SquareTerminal,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import { Markdown } from "./markdown";

type Part = UIMessage["parts"][number];
type ToolPart = Extract<Part, { toolCallId: string }>;

const stateOf = ({ state }: ToolPart): [LucideIcon, string] => {
  if (state === "output-available") return [Check, "Done"];
  return state === "output-error" ? [CircleX, "Failed"] : [Clock, "Running"];
};

const toolKinds: [LucideIcon, string, ...string[]][] = [
  [SquareTerminal, "command", "Bash"],
  [Pencil, "edit", "Edit", "Write", "NotebookEdit"],
  [Search, "lookup", "Read", "Grep", "Glob", "WebFetch", "WebSearch"],
  [Wrench, "other step"],
];
const kindOf = (part: ToolPart) => toolKinds.find(([, , ...names]) => names.includes(getToolName(part))) ?? toolKinds[3];
const titleOf = (part: ToolPart) => part.title ?? getToolName(part);

const line = "flex min-h-8 list-none items-center gap-2 rounded-md text-sm hover:bg-accent max-md:min-h-11 [&::-webkit-details-marker]:hidden [&>svg]:size-4 [&>svg]:shrink-0";

function ToolCall({ part }: { part: ToolPart }) {
  const [StateIcon, word] = stateOf(part);
  const [Icon] = kindOf(part);
  const blocks = Object.entries({ Input: part.input, Result: part.output, Error: part.errorText });
  return (
    <details>
      <summary className={cn(line, "px-2")}>
        <Icon aria-hidden />
        <span className="min-w-0 flex-1 truncate">{titleOf(part)}</span>
        <StateIcon aria-hidden />
        <span className={cn(part.state === "output-available" && "sr-only")}>{word}</span>
      </summary>
      <div className="grid gap-2 px-2 pt-1 pb-3 *:min-w-0">
        {blocks
          .filter(([, value]) => value !== undefined)
          .map(([label, value]) => (
            <div key={label} className="grid gap-1">
              <span className="text-sm text-muted-foreground">{label}</span>
              <pre className="max-h-64 overflow-auto rounded-md border bg-card p-2 text-sm whitespace-pre-wrap wrap-anywhere">{typeof value === "string" ? value : JSON.stringify(value, null, 2)}</pre>
            </div>
          ))}
      </div>
    </details>
  );
}

function Work({ parts, live }: { parts: ToolPart[]; live: boolean }) {
  const failed = parts.filter(({ state }) => state === "output-error").length;
  const counts = toolKinds.flatMap((kind) => {
    const count = parts.filter((part) => kindOf(part) === kind).length;
    return count ? [`${count} ${kind[1]}${count === 1 ? "" : "s"}`] : [];
  });
  return (
    <details className="group/work">
      <summary className={cn(line, "text-muted-foreground")}>
        <ChevronRight aria-hidden className="group-open/work:rotate-90 motion-safe:transition-transform" />
        <span className="min-w-0 truncate">{live ? titleOf(parts[parts.length - 1]) : counts.join(", ")}</span>
        {failed > 0 && (
          <>
            <CircleX aria-hidden />
            <span className="shrink-0">{failed} failed</span>
          </>
        )}
      </summary>
      <div className="ml-2 border-l pl-2">
        {parts.map((part) => (
          <ToolCall key={part.toolCallId} part={part} />
        ))}
      </div>
    </details>
  );
}

// Tool calls in a row become one line that opens.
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
    return mine ? <p className="whitespace-pre-wrap wrap-anywhere">{part.text}</p> : <Markdown>{part.text}</Markdown>;
  }
  if (part.type !== "file") return null;
  return (
    <a href={part.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 wrap-anywhere">
      <File aria-hidden className="size-4 shrink-0" />
      {part.filename ?? "Open file"}
    </a>
  );
}

type MessageListProps<Message> = {
  messages: Message[];
  footer?: (message: Message) => ReactNode;
  status: ChatStatus;
  assistant: string;
  waiting?: string;
  className?: string;
};

export function MessageList<Message extends UIMessage>({
  messages,
  footer,
  status,
  assistant,
  waiting = `Waiting for ${assistant}`,
  className,
}: MessageListProps<Message>) {
  const log = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(true);
  const answer = messages.findLast(({ role }) => role === "assistant")?.id;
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
          .map((message) => {
            const { id, role, parts } = message;
            const mine = role === "user";
            const streaming = status === "streaming" && id === answer;
            const blocks = blocksOf(parts);
            return (
              <article key={id} aria-label={mine ? "Request" : assistant} className={cn("mx-auto grid w-full max-w-192 gap-1", mine && "justify-items-end")}>
                <div className={cn("grid max-w-full gap-2 *:min-w-0", mine && "rounded-lg border border-input bg-card px-4 py-3 md:max-w-[80%]")}>
                  {blocks.map((block, index) =>
                    Array.isArray(block) ? (
                      <Work key={index} parts={block} live={streaming && index === blocks.length - 1} />
                    ) : (
                      <MessagePart key={index} part={block} mine={mine} />
                    ),
                  )}
                </div>
                <div className="text-xs text-muted-foreground empty:hidden">{footer?.(message)}</div>
              </article>
            );
          })}
        <p role="status" className="mx-auto flex w-full max-w-192 items-center gap-2 text-sm text-muted-foreground empty:hidden">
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
