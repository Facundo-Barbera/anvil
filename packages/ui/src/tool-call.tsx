"use client";

import { getToolName, type UIMessage } from "ai/ui";
import { ChevronRight, CircleX, FileText, Globe, ListTodo, LoaderCircle, Pencil, Search, SquareTerminal, Wrench, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "./lib/utils";
import { SideScroll } from "./side-scroll";

export type ToolPart = Extract<UIMessage["parts"][number], { toolCallId: string }>;

type Fields = Record<string, unknown>;

// What a tool was asked, in words, and what there is to read when its line is open.
type Look = { icon: LucideIcon; kind: string; verb?: string; subject: string; body?: ReactNode };

const text = (value: unknown) => (typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value, null, 2));

const parsed = (json: string): Fields | null => {
  try {
    const value: unknown = JSON.parse(json);
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Fields) : null;
  } catch {
    return null;
  }
};

// The input arrives as JSON text, and a long one is cut in the middle of its last field.
function fieldsOf(input: unknown): Fields | null {
  if (typeof input !== "string") return input && typeof input === "object" ? (input as Fields) : null;
  const start = input.replace(/\n\[cut\]$/, "").replace(/\\(u[\da-f]{0,3})?$/i, "");
  return parsed(input) ?? parsed(`${start}\n[cut]"}`.replaceAll("\n[cut]", "\\n[cut]")) ?? parsed(`${start}}`);
}

const shortPath = (path: unknown) => text(path).replace(/^\/home\/[^/]+\/workspace\/?/, "") || "the workspace";

// The longest line that is still read as columns or code. A longer one is prose or data, and reads better wrapped.
const LONGEST = 200;

function Block({ label, lines, children = lines }: { label?: string; lines: string; children?: ReactNode }) {
  const wraps = lines.split("\n").some((line) => line.length > LONGEST);
  return (
    <div className="rounded-md bg-muted pt-2">
      <SideScroll label={label} className="max-h-82 overflow-y-auto" cueClassName="px-3">
        <pre className={cn("min-w-full px-3 text-sm/5", wraps ? "whitespace-pre-wrap wrap-anywhere" : "w-max")}>{children}</pre>
      </SideScroll>
    </div>
  );
}

function Lines({ sign, children }: { sign: "+" | "-"; children: string }) {
  if (!children) return null;
  const added = sign === "+";
  return (
    <span className={cn("block", added ? "font-medium" : "text-muted-foreground line-through decoration-1")}>
      <span className="sr-only">{added ? "Added: " : "Removed: "}</span>
      {children.split("\n").map((line, index) => (
        <span key={index} className="block pl-4 -indent-4">
          {sign} {line}
        </span>
      ))}
    </span>
  );
}

function Values({ fields }: { fields: Fields }) {
  return (
    <dl className="grid gap-1 px-3 text-sm/5">
      {Object.entries(fields).map(([name, value]) => (
        <div key={name} className="grid grid-cols-[8rem_minmax(0,1fr)] gap-3 phone:grid-cols-[minmax(0,1fr)] phone:gap-0">
          <dt className="truncate text-muted-foreground">{name.replaceAll("_", " ")}</dt>
          <dd className="max-h-40 overflow-y-auto whitespace-pre-wrap wrap-anywhere">{text(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

function lookOf(part: ToolPart): Look {
  const name = getToolName(part);
  const fields = fieldsOf(part.input);
  if (!fields) return { icon: Wrench, kind: "other step", subject: part.title ?? name, body: part.input === undefined ? undefined : <Block lines={text(part.input)} /> };
  switch (name) {
    case "Bash":
      return {
        icon: SquareTerminal,
        kind: "command",
        subject: text(fields.description) || text(fields.command).split("\n")[0],
        body: <Block label="Command" lines={`$ ${text(fields.command)}`} />,
      };
    case "Read":
      return { icon: FileText, kind: "lookup", verb: "Read", subject: shortPath(fields.file_path) };
    case "Write":
      return { icon: Pencil, kind: "edit", verb: "Write", subject: shortPath(fields.file_path), body: <Block label="Content" lines={text(fields.content)} /> };
    case "Edit":
      return {
        icon: Pencil,
        kind: "edit",
        verb: "Edit",
        subject: shortPath(fields.file_path),
        body: (
          <Block label="Change" lines={`${text(fields.old_string)}\n${text(fields.new_string)}`}>
            <Lines sign="-">{text(fields.old_string)}</Lines>
            <Lines sign="+">{text(fields.new_string)}</Lines>
          </Block>
        ),
      };
    case "Grep":
    case "Glob":
      return { icon: Search, kind: "lookup", verb: name === "Grep" ? "Search" : "Find files", subject: `${text(fields.pattern)} in ${shortPath(fields.path)}` };
    case "WebFetch":
      return { icon: Globe, kind: "lookup", verb: "Open", subject: text(fields.url) };
    case "WebSearch":
      return { icon: Globe, kind: "lookup", verb: "Search the web for", subject: text(fields.query) };
    case "TodoWrite": {
      const todos = Array.isArray(fields.todos) ? (fields.todos as { content?: string; status?: string }[]) : [];
      const done = todos.filter(({ status }) => status === "completed").length;
      return {
        icon: ListTodo,
        kind: "other step",
        subject: `Update the list of steps, ${done} of ${todos.length} done`,
        body: <Values fields={Object.fromEntries(todos.map(({ content, status }) => [text(content), text(status).replaceAll("_", " ")]))} />,
      };
    }
    default: {
      const words = name.replace(/^mcp__/, "").replaceAll("__", ": ").replaceAll("_", " ");
      return { icon: Wrench, kind: "other step", subject: words, body: Object.keys(fields).length ? <Values fields={fields} /> : undefined };
    }
  }
}

// These say "done" in words. What they did is already in their line.
const QUIET = new Set(["Edit", "Write", "NotebookEdit", "TodoWrite"]);

function Result({ part }: { part: ToolPart }) {
  if (part.state === "output-error") return <Block label="Error" lines={part.errorText ?? ""} />;
  if (part.state !== "output-available" || QUIET.has(getToolName(part))) return null;
  const output = text(part.output);
  const fields = parsed(output);
  if (fields) return <Values fields={fields} />;
  return output.trim() ? <Block label="Result" lines={output} /> : <p className="px-3 text-sm text-muted-foreground">No output</p>;
}

// Draws what is inside only once it is open. A long thread has hundreds of these.
function Fold({ line, children }: { line: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)} className="min-w-0">
      <summary className="flex min-h-7 w-fit max-w-full list-none items-center gap-2 rounded-md text-sm text-muted-foreground hover:text-foreground touch:min-h-11 [&::-webkit-details-marker]:hidden [&>svg]:size-4 [&>svg]:shrink-0">
        {line}
      </summary>
      {open && children}
    </details>
  );
}

const chevron = <ChevronRight aria-hidden className="size-3! shrink-0 motion-safe:transition-transform [details[open]>summary>&]:rotate-90" />;

function Subject({ look: { icon: Icon, verb, subject }, part, live }: { look: Look; part: ToolPart; live: boolean }) {
  return (
    <>
      <Icon aria-hidden />
      <span className="min-w-0 truncate wrap-anywhere [details[open]>summary>&]:whitespace-normal">
        {verb && `${verb} `}
        <span className="text-foreground">{subject}</span>
      </span>
      {part.state === "output-error" && (
        <span className="inline-flex shrink-0 items-center gap-1 text-foreground">
          <CircleX aria-hidden className="size-4" />
          Failed
        </span>
      )}
      {part.state !== "output-error" && part.state !== "output-available" && <span className="shrink-0">{live ? "Running" : "Not finished"}</span>}
    </>
  );
}

function ToolCall({ part, live }: { part: ToolPart; live: boolean }) {
  const look = lookOf(part);
  return (
    <Fold
      line={
        <>
          <Subject look={look} part={part} live={live} />
          {chevron}
        </>
      }
    >
      <div className="grid gap-2 pt-1 pb-3 pl-6 *:min-w-0">
        {look.body}
        <Result part={part} />
      </div>
    </Fold>
  );
}

// Tool calls in a row are one line that opens. While they run, that line is the last of them.
export function ToolCalls({ parts, live }: { parts: ToolPart[]; live: boolean }) {
  if (parts.length === 1) return <ToolCall part={parts[0]} live={live} />;
  const failed = parts.filter(({ state }) => state === "output-error").length;
  const last = parts[parts.length - 1];
  const kinds = Object.groupBy(parts, (part) => lookOf(part).kind);
  const counts = Object.entries(kinds).map(([kind, items]) => `${items!.length} ${kind}${items!.length === 1 ? "" : "s"}`);
  return (
    <Fold
      line={
        live ? (
          <>
            <LoaderCircle aria-hidden className="motion-safe:animate-spin" />
            <Subject look={lookOf(last)} part={last} live />
          </>
        ) : (
          <>
            {chevron}
            <span className="min-w-0 truncate">
              {counts.join(", ")}
              {failed > 0 && `, ${failed} failed`}
            </span>
          </>
        )
      }
    >
      <div className="ml-1.5 border-l pl-3">
        {parts.map((part) => (
          <ToolCall key={part.toolCallId} part={part} live={live} />
        ))}
      </div>
    </Fold>
  );
}
