import type { Agent, AgentModel, FinishReport, ModelChoice, TurnGrant } from "@anvil/protocol";
import type { Conversation, ConversationPlace } from "../lifecycle/index.js";
import type { OwnerControl } from "./control.js";
import type { Inbox } from "./inbox.js";
import type { ModelCallLog } from "./model-calls.js";
import type { ThreadSession } from "./session.js";
import type { WorkerTool } from "./tools.js";

// What an agent does. What a helper of it does counts as progress, and the thread does not show it.
export type AgentEvent = { helper?: boolean } & (
  // A piece of the text that it is writing.
  | { type: "writing"; text: string }
  // A whole text. It takes the place of its pieces.
  | { type: "wrote"; text: string }
  // A call of a tool, by the names and inputs that the tools of Claude Code have. One with a known id says more about it.
  | { type: "called"; id: string; name: string; input: Record<string, unknown> }
  | { type: "returned"; id: string; output: string; failed: boolean }
);

export type AgentRun = {
  desktop: boolean;
  // As in owner/name.
  repository: string | null;
  // The names go into the instructions, and a shell reads the file before every command.
  secrets: { names: string[]; file: string | null };
  prompt: string;
  // What the agent works with. A message can change it, and it stays for the rest of the turn.
  chosen: { now: ModelChoice };
  // What it is told about its machine.
  instructions: string;
  // The owner took control, so the agent stops and goes on later.
  taken: AbortSignal;
  // The turn is over.
  signal: AbortSignal;
  session: ThreadSession;
  tools: WorkerTool[];
  planning: boolean;
  // What people write while it works. The agent gets it between two steps, and says which ones it read.
  inbox: Inbox;
  // Asks anvil for messages, right before the agent would end.
  checkInbox(): Promise<void>;
  // Everything it does, and nothing when it only shows that it is there.
  observe(events: AgentEvent[]): void;
  calls: ModelCallLog;
  // The models that it has for this account, when it says them itself.
  offers(models: AgentModel[]): void;
};

// Without a report the work goes on later. started says whether the agent got the prompt.
export type AgentAnswer = { report: FinishReport | null; started: boolean };

// A program that does the work of a thread. Claude Code is one, over its Agent SDK, and any agent that speaks the Agent
// Client Protocol can be another.
export interface AgentRuntime {
  agent: Agent;
  // Before every run: nothing is left that it could sign in with instead, and what protects its credential is in place.
  prepare(): Promise<void>;
  // Reads what it signs in with, once per turn. It is hidden like a secret, and null when it works without one.
  signIn(grant: TurnGrant): Promise<string | null>;
  // How its conversation is saved, and brought back on another machine.
  conversation(place: ConversationPlace): Conversation;
  // Starts the session of the thread or resumes it, sends the prompt and what people write meanwhile, and streams what it
  // does until it answered. It stops when the signals say so.
  run(run: AgentRun): Promise<AgentAnswer>;
}

// The agent could not sign in.
export class SignInError extends Error {}

export type RunInput = Omit<AgentRun, "taken"> & { runtime: AgentRuntime; control: OwnerControl };

export const nothingLeft = (agent: string): FinishReport => ({
  outcome: "done",
  response: `The message was removed before ${agent} read it, so there was nothing to do.`,
});

export async function runAgent({ runtime, prompt, control, ...run }: RunInput, name: string): Promise<FinishReport> {
  let task: string | null = prompt;
  for (;;) {
    await control.released(run.signal);
    await runtime.prepare();
    run.signal.throwIfAborted();
    const taken = control.taken();
    if (taken.aborted) continue;
    const said = [control.takeNote(), task].filter(Boolean).join("\n\n");
    if (!said && task !== null && !run.inbox.unread().length && run.inbox.withdrew()) return nothingLeft(name);
    const text = said || (run.inbox.unread().length ? "" : "Continue with the work.");
    const { report, started } = await runtime.run({ ...run, prompt: text, taken });
    if (report) return report;
    if (started) task = null;
  }
}
