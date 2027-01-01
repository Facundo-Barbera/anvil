import type { SessionUpdate, ToolUpdate } from "./acp.js";
import type { AgentEvent } from "./agent.js";
import { TOOL_SERVER } from "./managed-settings.js";

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);

// The tools of OpenCode under the names that the same tools of Claude Code have, so that a thread reads the same with both.
const known: Record<string, (input: Fields) => [string, Fields]> = {
  shell: (input) => ["Bash", input],
  read: ({ path, ...rest }) => ["Read", { file_path: path, ...rest }],
  write: ({ path, content }) => ["Write", { file_path: path, content }],
  edit: ({ path, oldString, newString }) => ["Edit", { file_path: path, old_string: oldString, new_string: newString }],
  glob: (input) => ["Glob", input],
  grep: (input) => ["Grep", input],
  webfetch: (input) => ["WebFetch", input],
  websearch: (input) => ["WebSearch", input],
  todowrite: (input) => ["TodoWrite", input],
  subagent: (input) => ["Agent", input],
  skill: (input) => ["Skill", input],
};

function calledAs(name: string, input: Fields): [string, Fields] {
  const own = known[name];
  if (own) return own(input);
  const tool = name.startsWith(`${TOOL_SERVER}_`) ? `mcp__${TOOL_SERVER}__${name.slice(TOOL_SERVER.length + 1)}` : name;
  return [tool, input];
}

type Diff = { path: string; oldText?: string | null; newText: string };

const diffsIn = ({ content }: ToolUpdate) => (content ?? []).filter((item): item is Diff & { type: "diff" } => item.type === "diff");

const textIn = ({ content }: ToolUpdate) =>
  (content ?? []).flatMap((item) => (item.type === "content" && item.content.type === "text" ? [item.content.text ?? ""] : [])).join("\n");

const changed = ({ path, oldText, newText }: Diff): [string, Fields] =>
  oldText ? ["Edit", { file_path: path, old_string: oldText, new_string: newText }] : ["Write", { file_path: path, content: newText }];

// What the updates of a session say that the agent did.
export function eventsOfUpdates() {
  // The text that is being written. What came before it in this prompt is over.
  let writing: { id: string | undefined; text: string } | null = null;
  let last = "";
  let plans = 0;
  const tools = new Map<string, { name: string; input: Fields; told: boolean }>();

  function end(): AgentEvent[] {
    if (!writing) return [];
    const { text } = writing;
    writing = null;
    if (!text.trim()) return [];
    last = text;
    return [{ type: "wrote", text }];
  }

  function onTool(update: ToolUpdate): AgentEvent[] {
    const { toolCallId: id, name, title, rawInput, status } = update;
    const tool = tools.get(id) ?? { name: name ?? title ?? "tool", input: {}, told: false };
    tools.set(id, tool);
    if (name) tool.name = name;
    if (isFields(rawInput) && Object.keys(rawInput).length) tool.input = rawInput;
    // A call begins before its input is there.
    if (!status || status === "pending") return [];
    const over = status === "completed" || status === "failed";
    const events: AgentEvent[] = [];
    const diffs = over ? diffsIn(update) : [];
    // One tool can change several files, and only says which ones at the end.
    const first = !known[tool.name] && diffs[0] ? changed(diffs[0]) : calledAs(tool.name, tool.input);
    if (!tool.told || (over && diffs.length)) events.push({ type: "called", id, name: first[0], input: first[1] });
    tool.told = true;
    if (!over) return events;
    tools.delete(id);
    const result = { output: textIn(update), failed: status === "failed" };
    events.push({ type: "returned", id, ...result });
    diffs.slice(1).forEach((diff, at) => {
      const [as, input] = changed(diff);
      events.push({ type: "called", id: `${id}:${at + 1}`, name: as, input }, { type: "returned", id: `${id}:${at + 1}`, ...result });
    });
    return events;
  }

  return {
    begin() {
      last = "";
    },
    // The last text of the prompt, which is its answer.
    text: () => last,
    end,
    of(update: SessionUpdate): AgentEvent[] {
      switch (update.sessionUpdate) {
        case "agent_message_chunk": {
          const { messageId, content } = update;
          if (content.type !== "text" || !content.text) return [];
          const before = writing && writing.id !== messageId ? end() : [];
          writing ??= { id: messageId, text: "" };
          writing.text += content.text;
          return [...before, { type: "writing", text: content.text }];
        }
        case "tool_call":
        case "tool_call_update":
          return [...end(), ...onTool(update)];
        case "plan": {
          const id = `plan-${plans++}`;
          return [...end(), { type: "called", id, name: "TodoWrite", input: { todos: update.entries } }, { type: "returned", id, output: "", failed: false }];
        }
        default:
          return [];
      }
    },
  };
}
