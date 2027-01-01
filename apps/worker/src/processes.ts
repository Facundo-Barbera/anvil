import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { shell } from "../lifecycle/run-as.js";
import type { AgentUser } from "./environment.js";
import type { Inbox } from "./inbox.js";
import { isolated, type Commands, type Isolated } from "./isolated.js";
import { answer, type WorkerTool } from "./tools.js";

const LOOK_MS = 3_000;
const SHOWN = 2_000;

const RUN = `mkdir -p "$(dirname "$1")" && exec > "$1" 2>&1 || exit
/bin/bash -c "$2"; code=$?
echo "[ended with exit code $code]"; exit $code`;

// The names and more than is shown of the end of every log, so that a secret in it is whole, read as the agent because the agent can change that folder.
const LOGS = `cd "$1" 2> /dev/null || exit 0
for log in *.log; do
  if [ -f "$log" ]; then printf '%s\\0%s\\0' "\${log%.log}" "$(tail -c 64000 "./$log")"; fi
done`;

const nameSchema = { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,39}$", description: "Such as web" };

// Claude Code gives every command its own process namespace, which hides its token, and the kernel ends all of a
// namespace with its first process. So what has to outlive a command starts here, in a namespace of its own. It ends
// with the worker.
export function agentProcesses(user: AgentUser) {
  const running = new Map<string, Isolated>();
  const folder = path.join(user.home, ".anvil/processes");
  const logOf = (name: string) => path.join(folder, `${name}.log`);

  async function list(clean: Commands["clean"]) {
    const fields = (await shell({ dir: user.workspace, user }, LOGS, folder)).split("\0");
    const found = new Map<string, string>();
    for (let at = 0; at + 1 < fields.length; at += 2) found.set(fields[at]!, fields[at + 1]!);
    return [...new Set([...running.keys(), ...found.keys()])].map((name) => ({
      name,
      text: `${name}: ${running.has(name) ? "running" : "not running"}. The end of ${logOf(name)}:\n${clean(found.get(name) ?? "").slice(-SHOWN)}`,
    }));
  }
  const show = async (name: string, clean: Commands["clean"]) => (await list(clean)).find((item) => item.name === name)?.text ?? `${name}: no output`;

  return (commands: Commands, inbox: Inbox): WorkerTool[] => [
    {
      name: "start_process",
      description:
        "Start a command that has to keep running after this call: a dev server, or a long check while you work on something else. It runs in the workspace, stays up between turns, and ends with stop_process or when the machine turns off or restarts. Its output goes to a file you can read. Do not put & or nohup in the command.",
      inputSchema: {
        type: "object",
        properties: { name: nameSchema, command: { type: "string", minLength: 1, description: "Run by bash" } },
        required: ["name", "command"],
        additionalProperties: false,
      },
      async run(input) {
        const { name, command } = input as { name: string; command: string };
        if (running.has(name)) return answer(`${name} is already running. Use stop_process first to replace it.`, true);
        const started = isolated(user, ["/bin/bash", "-c", RUN, "bash", logOf(name), command], commands);
        running.set(name, started);
        const ended = started.ended.then(({ output }) => {
          if (running.get(name) === started) running.delete(name);
          return output;
        });
        const problem = await Promise.race([ended, pause(LOOK_MS, null)]);
        return answer([await show(name, commands.clean), problem].filter(Boolean).join("\n"), !running.has(name));
      },
    },
    {
      name: "wait_process",
      description:
        "Wait until something that start_process started ends, and get the end of its output with its exit code. It returns at that moment, or earlier if somebody writes to you. Use it instead of sleep or of asking list_processes again and again. Do not use it for what never ends, such as a dev server.",
      inputSchema: {
        type: "object",
        properties: { name: nameSchema },
        required: ["name"],
        additionalProperties: false,
      },
      async run(input) {
        const { name } = input as { name: string };
        const started = running.get(name);
        if (started && !inbox.unread().length) {
          const over = new AbortController();
          await Promise.race([started.ended, inbox.arrival(over.signal)]);
          over.abort();
        }
        return answer(await show(name, commands.clean));
      },
    },
    {
      name: "list_processes",
      description:
        "Show what start_process started in this thread, whether it still runs, and the end of its output. If something is not running and its output has no exit code, it was stopped or killed, or the machine restarted: start it again if you need it. A new machine has an empty list.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      async run() {
        const all = await list(commands.clean);
        return answer(all.map(({ text }) => text).join("\n\n") || "Nothing was started.");
      },
    },
    {
      name: "stop_process",
      description: "Stop what start_process started, with everything it started itself.",
      inputSchema: {
        type: "object",
        properties: { name: nameSchema },
        required: ["name"],
        additionalProperties: false,
      },
      async run(input) {
        const { name } = input as { name: string };
        const started = running.get(name);
        if (!started) return answer(`${name} is not running.`, true);
        started.stop();
        await started.ended;
        return answer(`${name} was stopped.`);
      },
    },
  ];
}
