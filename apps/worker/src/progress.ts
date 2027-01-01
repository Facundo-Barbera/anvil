import type { Progress, ThreadPart } from "@anvil/protocol";
import { pause, pauseAfter, Refused } from "./anvil.js";
import type { Redactor } from "./redact.js";
import type { AgentEvent } from "./runtime.js";

const PAUSE = 1_000;
const SHOWN = 4_000;

type ToolPart = Extract<ThreadPart, { type: "dynamic-tool" }>;

// Postgres refuses NUL and half characters in JSON.
const storable = (text: string) => Buffer.from(text.replaceAll("\0", "")).toString();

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
    observe(event: AgentEvent) {
      if (event.type === "started") return;
      if (event.type === "text") return write(event.text, false);
      if (event.type === "said") return write(event.text, true);
      const part = parts.find((item): item is ToolPart => item.type === "dynamic-tool" && item.toolCallId === event.id);
      if (event.type === "result") {
        if (!part) return;
        const output = short(event.output);
        Object.assign(part, event.failed ? { state: "output-error", errorText: output } : { state: "output-available", output });
        return changed(part);
      }
      const { id, name, input } = event;
      const asked = { toolName: name, title: titleOf(name, input), input: short(JSON.stringify(input, null, 2)) };
      changed(part ? Object.assign(part, asked) : add({ type: "dynamic-tool", toolCallId: id, state: "input-available", ...asked }));
    },
  };
}
