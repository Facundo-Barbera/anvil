import { ModelChoiceError, type WantedModel } from "./models.js";

// The programs that can do the work of a thread. The names stay, because projects, threads and bots use them.
export const agents = ["claude", "opencode"] as const;
export type Agent = (typeof agents)[number];

export const agentNames: Record<Agent, string> = { claude: "Claude", opencode: "OpenCode" };

// What a thread uses when nobody chose.
export const defaultAgent: Agent = "claude";

export const readAgent = (stored: string | null | undefined): Agent => agents.find((name) => name === stored) ?? defaultAgent;

// The agent that somebody asked for. agent_model is a model of an agent other than Claude, by its own id.
export type WantedAgent = { agent?: Agent; agent_model?: string };

// Who names only a model means the agent that has it, whatever the flow or the project uses.
export function wantedAgent({ agent, agent_model, model }: WantedAgent & WantedModel): WantedAgent {
  if (agent_model && (agent === "claude" || model)) throw new ModelChoiceError("agent_model is for OpenCode. Claude takes model.");
  if (agent === "opencode" && model) throw new ModelChoiceError("model is for Claude. OpenCode takes agent_model.");
  return { agent: agent ?? (agent_model ? "opencode" : model ? "claude" : undefined), agent_model };
}

export const AGENT_MODEL = /^[!-~]{1,120}$/;

// A model that the agent itself offers, such as opencode/big-pickle. The models of Claude are in models.ts instead.
export type AgentModel = { id: string; name: string };

// The keys of the OpenCode accounts.
export const openCodeAccountSecrets = "anvil/opencode-accounts/";

// What https://opencode.ai/auth shows. It can be copied with the spaces around it.
export function readOpenCodeKey(text: string | undefined) {
  const key = text?.trim() ?? "";
  return /^[\w.-]{16,512}$/.test(key) ? key : null;
}
