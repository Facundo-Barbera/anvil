import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { Progress, ThreadPart } from "@anvil/protocol";
import { pause, pauseAfter, Refused } from "./anvil.js";
import type { Redactor } from "./redact.js";

const PAUSE = 1_000;
const SHOWN = 4_000;

type ToolPart = Extract<ThreadPart, { type: "dynamic-tool" }>;

// Postgres refuses NUL and half characters in JSON.
const storable = (text: string) => Buffer.from(text.replaceAll("\0", "")).toString();

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((block) => (block?.type === "text" ? block.text : `[${block?.type}]`)).join("\n")
      : "";

export function progress(send: (progress: Progress) => Promise<void>, redact: () => Redactor) {
  const parts: ThreadPart[] = [];
  let writing: Extract<ThreadPart, { type: "text" }> | null = null;
  let changedFrom = Infinity;
  let timer: NodeJS.Timeout | undefined;
  let nextAt = 0;
  let failures = 0;
  let sending: Promise<unknown> | null = null;

  // Secrets go before the text is cut, because half of one would not be found.
  const short = (text: string) => {
    const clean = redact().clean(text);
    return storable(clean.length > SHOWN ? `${clean.slice(0, SHOWN)}\n[cut]` : clean);
  };

  function titleOf(name: string, input: Record<string, unknown>) {
    const about = input.description ?? input.file_path ?? input.pattern ?? input.query ?? input.url;
    return typeof about === "string" ? storable(`${name}: ${redact().clean(about).slice(0, 120)}`) : undefined;
  }

  // The text that is still being written can end in the first half of a secret.
  const shown = (part: ThreadPart) => {
    if (part.type !== "text") return part;
    const { clean, cleanStart } = redact();
    return { ...part, text: storable((part === writing ? cleanStart : clean)(part.text)) };
  };

  function changed(part: ThreadPart) {
    changedFrom = Math.min(changedFrom, parts.indexOf(part));
    plan();
  }

  function plan() {
    if (sending || changedFrom === Infinity) return;
    timer ??= setTimeout(() => {
      timer = undefined;
      sending = sendOnce().finally(() => {
        sending = null;
        plan();
      });
    }, Math.max(0, nextAt - Date.now()));
  }

  function add<Part extends ThreadPart>(part: Part) {
    parts.push(part);
    return part;
  }

  // What was not sent stays, and goes with the next one.
  async function sendOnce() {
    const from = changedFrom;
    changedFrom = Infinity;
    nextAt = Date.now() + PAUSE;
    try {
      await send({ from, parts: parts.slice(from).map(shown) });
      failures = 0;
    } catch (error) {
      console.error(`Progress was not sent: ${error instanceof Error ? error.message : "unknown"}`);
      changedFrom = Math.min(changedFrom, from);
      nextAt = Date.now() + pauseAfter(++failures);
      return error instanceof Refused;
    }
    return false;
  }

  // The end of a turn waits until anvil has all of it, or does not want it.
  async function flush() {
    clearTimeout(timer);
    timer = undefined;
    await sending;
    clearTimeout(timer);
    timer = undefined;
    while (changedFrom !== Infinity && !(await sendOnce())) if (changedFrom !== Infinity) await pause(nextAt - Date.now());
  }

  function write(text: string, whole: boolean) {
    writing ??= add({ type: "text", text: "" });
    writing.text = whole ? text : writing.text + text;
    changed(writing);
    if (whole) writing = null;
  }

  return {
    flush,
    // Something the worker says itself.
    say: (text: string) => write(text, true),
    got(messageId: string) {
      writing = null;
      changed(add({ type: "data-message", id: messageId }));
    },
    observe(message: SDKMessage) {
      if (message.type === "stream_event" && !message.parent_tool_use_id) {
        const { event } = message;
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") write(event.delta.text, false);
      }
      if (message.type === "assistant" && !message.parent_tool_use_id) {
        for (const block of message.message.content) {
          if (block.type === "text" && block.text.trim()) write(block.text, true);
          if (block.type !== "tool_use") continue;
          const input = block.input as Record<string, unknown>;
          changed(
            add({
              type: "dynamic-tool",
              toolCallId: block.id,
              toolName: block.name,
              title: titleOf(block.name, input),
              state: "input-available",
              input: short(JSON.stringify(input, null, 2)),
            }),
          );
        }
      }
      if (message.type === "user" && !message.parent_tool_use_id && Array.isArray(message.message.content)) {
        for (const block of message.message.content) {
          if (block.type !== "tool_result") continue;
          const part = parts.find(
            (item): item is ToolPart => item.type === "dynamic-tool" && item.toolCallId === block.tool_use_id,
          );
          if (!part) continue;
          const output = short(textOf(block.content));
          Object.assign(
            part,
            block.is_error ? { state: "output-error", errorText: output } : { state: "output-available", output },
          );
          changed(part);
        }
      }
    },
  };
}
