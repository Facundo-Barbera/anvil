import { createHash } from "node:crypto";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { Stall } from "@anvil/protocol";
import { storable, type Redactor } from "./redact.js";

// Of 7016 pauses in the 215 turns of a week, the longest of a healthy turn was 14 minutes, and the one of a turn that was stuck
// was 101. So this is twice the longest healthy one.
const STUCK = 30 * 60_000;
const LAST = 5;
const SHOWN = 200;

type Action = { tool: string; input: string; print: string; startedAt: string; endedAt: string | null; times: number };

// The same command with another description, time limit or sleep is the same.
function printOf(tool: string, input: Record<string, unknown>) {
  const told = JSON.stringify(input, (name, value) => (name === "description" || name === "timeout" ? undefined : value));
  const text = told.replace(/\b(sleep|timeout)\s+[\d.]+[smh]?/g, "$1");
  return createHash("sha256").update(`${tool} ${text}`).digest("base64");
}

function shownOf(input: Record<string, unknown>) {
  const about = input.command ?? input.file_path ?? input.pattern ?? input.query ?? input.url ?? input.name ?? input.description;
  return typeof about === "string" ? about : JSON.stringify(input);
}

// Tells once when the agent did nothing new for a long time, and once when it does again. It never stops anything. New is a tool that
// ended and had not run like that before in this turn, a text that does not come between two repetitions, or a message that the agent
// read. Helpers of the agent count too. Everything is kept here, so until there is something to tell nobody is asked.
export function stallWatch(send: (stall: Stall | null) => Promise<boolean>, redact: () => Redactor) {
  const open = new Map<string, Action>();
  const seen = new Set<string>();
  let last: Action[] = [];
  let repeating = false;
  let movedAt = Date.now();
  // "unsure" while anvil did not answer: it may have heard it.
  let told: "nothing" | "unsure" | "stuck" = "nothing";
  let telling = false;

  const moved = () => {
    movedAt = Date.now();
  };

  function began(id: string, tool: string, input: Record<string, unknown>) {
    const print = printOf(tool, input);
    const now = new Date().toISOString();
    let action = last.at(-1);
    if (action?.print === print) Object.assign(action, { endedAt: null, times: action.times + 1 });
    else {
      action = { tool, input: shownOf(input), print, startedAt: now, endedAt: null, times: 1 };
      last = [...last, action].slice(-LAST);
    }
    open.set(id, action);
  }

  function ended(id: string) {
    const action = open.get(id);
    if (!action) return;
    open.delete(id);
    action.endedAt = new Date().toISOString();
    repeating = seen.has(action.print);
    seen.add(action.print);
    if (!repeating) moved();
  }

  const shown = ({ tool, input, startedAt, endedAt, times }: Action) => ({
    tool,
    input: storable(redact().clean(input).slice(0, SHOWN)),
    startedAt,
    endedAt,
    times,
  });

  return {
    moved,
    observe(message: SDKMessage) {
      if (message.type === "assistant") {
        for (const block of message.message.content) {
          if (block.type === "text" && block.text.trim() && !repeating) moved();
          if (block.type === "tool_use") began(block.id, block.name, block.input as Record<string, unknown>);
        }
      }
      if (message.type === "user" && Array.isArray(message.message.content)) {
        for (const block of message.message.content) if (block.type === "tool_result") ended(block.tool_use_id);
      }
    },
    async look() {
      const idleMs = Date.now() - movedAt;
      const stuck = idleMs >= STUCK;
      if (telling || told === (stuck ? "stuck" : "nothing")) return;
      telling = true;
      told = "unsure";
      if (await send(stuck ? { idleMs, actions: last.map(shown) } : null)) told = stuck ? "stuck" : "nothing";
      telling = false;
    },
  };
}
