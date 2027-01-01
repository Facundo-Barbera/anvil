import type { OwnerControl } from "./control.js";
import type { FinishReport } from "@anvil/protocol";
import { NOTHING_LEFT, type AgentRuntime, type Work } from "./runtime.js";
import { serveTools } from "./tool-server.js";
import type { WorkerTool } from "./tools.js";

type AgentRun = Omit<Work, "taken" | "tools"> & {
  runtime: AgentRuntime;
  tools: WorkerTool[];
  control: OwnerControl;
  prepare: () => Promise<void>;
};

// Lets the agent work until it has an answer, and again after each time its owner took the machine.
export async function runAgent({ runtime, prompt, control, prepare, tools, ...work }: AgentRun): Promise<FinishReport> {
  const server = await serveTools(tools);
  let task: string | null = prompt;
  try {
    for (;;) {
      await control.released(work.signal);
      await prepare();
      work.signal.throwIfAborted();
      const taken = control.taken();
      if (taken.aborted) continue;
      const said = [control.takeNote(), task].filter(Boolean).join("\n\n");
      if (!said && task !== null && !work.inbox.unread().length && work.inbox.withdrew()) return NOTHING_LEFT;
      const text = said || (work.inbox.unread().length ? "" : "Continue with the work.");
      const { report, started } = await runtime.work({ ...work, prompt: text, taken, tools: server });
      if (report) return report;
      if (started) task = null;
    }
  } finally {
    await server.close();
  }
}
