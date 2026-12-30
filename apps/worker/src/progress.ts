import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { Progress, ThreadPart } from "@anvil/protocol";

const PAUSE = 1_000;
const SHOWN = 4_000;

type ToolPart = Extract<ThreadPart, { type: "dynamic-tool" }>;

// Postgres refuses NUL and half characters in JSON.
const storable = (text: string) => Buffer.from(text.replaceAll("\0", "")).toString();

const short = (text: string) => storable(text.length > SHOWN ? `${text.slice(0, SHOWN)}\n[cut]` : text);

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((block) => (block?.type === "text" ? block.text : `[${block?.type}]`)).join("\n")
      : "";

function titleOf(name: string, input: Record<string, unknown>) {
  const about = input.description ?? input.file_path ?? input.pattern ?? input.query ?? input.url;
  return typeof about === "string" ? storable(`${name}: ${about.slice(0, 120)}`) : undefined;
}

export function progress(send: (progress: Progress) => Promise<void>, clean: (text: string) => string) {
  const parts: ThreadPart[] = [];
  let writing: Extract<ThreadPart, { type: "text" }> | null = null;
  let changedFrom = Infinity;
  let timer: NodeJS.Timeout | undefined;
  let flushedAt = 0;
  let sending = Promise.resolve();

  function changed(part: ThreadPart) {
    changedFrom = Math.min(changedFrom, parts.indexOf(part));
    timer ??= setTimeout(flush, Math.max(0, flushedAt + PAUSE - Date.now()));
  }

  function add<Part extends ThreadPart>(part: Part) {
    parts.push(part);
    return part;
  }

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    flushedAt = Date.now();
    sending = sending.then(async () => {
      if (changedFrom === Infinity) return;
      const from = changedFrom;
      changedFrom = Infinity;
      try {
        await send({ from, parts: JSON.parse(clean(JSON.stringify(parts.slice(from)))) });
      } catch (error) {
        console.error(`Progress was not sent: ${error instanceof Error ? error.message : "unknown"}`);
        changedFrom = Math.min(changedFrom, from);
      }
    });
    return sending;
  }

  function write(text: string, whole: boolean) {
    writing ??= add({ type: "text", text: "" });
    writing.text = storable(whole ? text : writing.text + text);
    changed(writing);
    if (whole) writing = null;
  }

  return {
    flush,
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
