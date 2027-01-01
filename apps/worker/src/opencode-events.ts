import type { SessionUpdate, ToolCallContent } from "@agentclientprotocol/sdk";
import { TOOL_SERVER } from "./managed-settings.js";
import type { AgentEvent } from "./runtime.js";

type Fields = Record<string, unknown>;
type Call = { name: string; input: Fields; shown: string };
type Diff = Extract<ToolCallContent, { type: "diff" }>;

// The tools of OpenCode under the names and fields that the thread already draws.
const KNOWN: Record<string, (input: Fields) => { name: string; input: Fields }> = {
  shell: ({ command, description }) => ({ name: "Bash", input: { command, description } }),
  read: ({ path, ...rest }) => ({ name: "Read", input: { file_path: path, ...rest } }),
  write: ({ path, content }) => ({ name: "Write", input: { file_path: path, content } }),
  edit: ({ path, oldString, newString }) => ({ name: "Edit", input: { file_path: path, old_string: oldString, new_string: newString } }),
  grep: (input) => ({ name: "Grep", input }),
  glob: (input) => ({ name: "Glob", input }),
  webfetch: (input) => ({ name: "WebFetch", input }),
  websearch: (input) => ({ name: "WebSearch", input }),
};

function look(name: string, input: Fields) {
  const known = KNOWN[name]?.(input);
  if (known) return known;
  const own = name.startsWith(`${TOOL_SERVER}_`) ? `mcp__${TOOL_SERVER}__${name.slice(TOOL_SERVER.length + 1)}` : name;
  return { name: own, input };
}

const fieldsOf = (value: unknown): Fields => (value && typeof value === "object" && !Array.isArray(value) ? (value as Fields) : {});

const textOf = (content: ToolCallContent[]) =>
  content.flatMap((item) => (item.type === "content" ? [item.content.type === "text" ? item.content.text : `[${item.content.type}]`] : [])).join("\n");

// For OpenCode a command is completed however it ended. Only what it adds to the output tells.
function endedBadly(rawOutput: unknown) {
  const { exit, signal } = fieldsOf(fieldsOf(rawOutput).metadata);
  return Boolean(exit || signal);
}

// Only the lines between the first and the last one that changed.
function changeOf({ path, oldText, newText }: Diff): Fields {
  const before = (oldText ?? "").split("\n");
  const after = newText.split("\n");
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start += 1;
  let end = 0;
  while (end < before.length - start && end < after.length - start && before.at(-1 - end) === after.at(-1 - end)) end += 1;
  const between = (lines: string[]) => lines.slice(start, lines.length - end).join("\n");
  return { file_path: path, old_string: between(before), new_string: between(after) };
}

// What OpenCode says over ACP, as the thread shows it. Its thoughts are left out, as those of Claude are.
export function openCodeEvents(observe: (event: AgentEvent) => void) {
  const calls = new Map<string, Call>();
  const busy = new Set<string>();
  let busySince = 0;
  let plans = 0;
  let writing: { id: string | null | undefined; text: string } | null = null;
  // Since the last prompt.
  let answer = "";
  let firstAt: number | null = null;
  let toolMs = 0;
  let costUsd: number | null = null;

  function close() {
    if (!writing) return;
    observe({ type: "said", text: writing.text });
    if (writing.text.trim()) answer = writing.text;
    writing = null;
  }

  function works(id: string, on: boolean) {
    if (on && !busy.size) busySince = Date.now();
    if (on) busy.add(id);
    else if (busy.delete(id) && !busy.size) toolMs += Date.now() - busySince;
  }

  function tell(id: string, call: Call) {
    const { name, input } = look(call.name, call.input);
    const shown = JSON.stringify([name, input]);
    if (shown === call.shown) return;
    call.shown = shown;
    observe({ type: "tool", id, name, input });
  }

  function follow(update: Extract<SessionUpdate, { sessionUpdate: "tool_call" | "tool_call_update" }>) {
    const { toolCallId: id, status, content } = update;
    const call = calls.get(id) ?? { name: update.name ?? update.title ?? "tool", input: {}, shown: "" };
    calls.set(id, call);
    // The list of steps comes as a plan too.
    if (call.name === "todowrite") return;
    if (update.rawInput !== undefined) call.input = fieldsOf(update.rawInput);
    works(id, status === "in_progress" || (status !== "completed" && status !== "failed" && busy.has(id)));
    // Before it runs, its input is not written yet.
    if (!status || status === "pending") return;
    tell(id, call);
    if (status === "in_progress") return;
    observe({ type: "result", id, output: textOf(content ?? []), failed: status === "failed" || endedBadly(update.rawOutput) });
    if (look(call.name, call.input).name === "Edit" || look(call.name, call.input).name === "Write") return;
    for (const [index, diff] of (content ?? []).filter((item): item is Diff => item.type === "diff").entries()) {
      observe({ type: "tool", id: `${id}#${index}`, name: "Edit", input: changeOf(diff) });
      observe({ type: "result", id: `${id}#${index}`, output: "", failed: false });
    }
  }

  return {
    update(update: SessionUpdate) {
      switch (update.sessionUpdate) {
        case "agent_message_chunk": {
          if (update.content.type !== "text") return;
          firstAt ??= Date.now();
          if (writing && writing.id !== update.messageId) close();
          writing ??= { id: update.messageId, text: "" };
          writing.text += update.content.text;
          return observe({ type: "text", text: update.content.text });
        }
        case "agent_thought_chunk":
          firstAt ??= Date.now();
          return;
        case "tool_call":
        case "tool_call_update":
          firstAt ??= Date.now();
          close();
          return follow(update);
        case "plan": {
          close();
          const id = `plan-${Date.now()}-${(plans += 1)}`;
          observe({ type: "tool", id, name: "TodoWrite", input: { todos: update.entries.map(({ content, status }) => ({ content, status })) } });
          return observe({ type: "result", id, output: "", failed: false });
        }
        case "usage_update":
          if (update.cost?.currency === "USD") costUsd = update.cost.amount;
      }
    },
    begin() {
      answer = "";
      firstAt = null;
      toolMs = 0;
    },
    // What the last prompt came to. The cost is the one of the whole session.
    end() {
      close();
      for (const id of [...busy]) works(id, false);
      return { answer, firstAt, toolMs, costUsd };
    },
  };
}
