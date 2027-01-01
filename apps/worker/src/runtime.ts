import type { FinishReport } from "@anvil/protocol";
import type { Inbox } from "./inbox.js";
import type { ToolServer } from "./tool-server.js";

// What an agent does, as the thread shows it. Text comes in pieces until it is said. A tool that is told again replaces
// what was known of it.
export type AgentEvent =
  // The agent is there and takes its work.
  | { type: "started" }
  | { type: "text"; text: string }
  | { type: "said"; text: string }
  | { type: "tool"; id: string; name: string; input: Record<string, unknown> }
  | { type: "result"; id: string; output: string; failed: boolean };

export type Work = {
  // Empty when there are only messages.
  prompt: string;
  // What it is told about its machine.
  instructions: string;
  // Without the tools that change files.
  planning: boolean;
  tools: ToolServer;
  // What comes while it works. It hears of a message as soon as it can, and says when it read one.
  inbox: Inbox;
  // Asks anvil for messages, right before the agent would end.
  checkInbox(): Promise<void>;
  // The owner took the machine: the agent stops, and goes on later.
  taken: AbortSignal;
  signal: AbortSignal;
  observe(event: AgentEvent): void;
};

// Without a report the owner took the machine first. It started once the agent did something with the prompt.
export type Worked = { report: FinishReport | null; started: boolean };

// The program that does the work of a turn. It is made for one turn with what it needs: its key, its model, where the
// session is kept, and who counts its calls and its cost.
export interface AgentRuntime {
  // Which of these messages the conversation already holds, when a worker had them before.
  holds(ids: string[]): Promise<string[]>;
  // Starts the session or goes on with the one of the thread, until everything it was given has an answer.
  work(work: Work): Promise<Worked>;
}

export const NOTHING_LEFT: FinishReport = { outcome: "done", response: "The message was removed before the agent read it, so there was nothing to do." };
