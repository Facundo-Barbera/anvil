// Who does the work of a thread. It stays the same for all of a thread, because neither reads the conversation of the other.
export const agents = ["claude", "opencode"] as const;
export type Agent = (typeof agents)[number];
export const agentNames: Record<Agent, string> = { claude: "Claude", opencode: "OpenCode" };

// A model as an agent names it, for the agents that say themselves which ones they have.
export type AgentModel = { id: string; name: string };

// USD per million tokens at the API of Anthropic. The estimates use these, and no plan is billed with them.
type Price = { input: number; cached: number; write5m: number; write1h: number; output: number };

// What goes to the cache costs 1.25 times the input for 5 minutes, and twice the input for an hour.
const price = (input: number, output: number, cached: number): Price => ({ input, cached, write5m: input * 1.25, write1h: input * 2, output });

type ModelFacts = { id: string; name: string; provider: string; use: string; price: Price; fast: Price | null };

// The models of Claude that a person or a bot can choose. Those of OpenCode come from OpenCode. The names stay when a version changes, because recipes and bots use them.
const facts = {
  opus: { id: "claude-opus-5-6", name: "Opus 5.6", provider: "Anthropic", use: "most work", price: price(4, 20, 0.2), fast: null },
  sonnet: { id: "claude-sonnet-5-6", name: "Sonnet 5.6", provider: "Anthropic", use: "simple tasks", price: price(2, 10, 0.1), fast: null },
  fable: { id: "claude-fable-5-2", name: "Fable 5.2", provider: "Anthropic", use: "only if you choose it", price: price(8, 40, 0.2), fast: price(16, 80, 0.4) },
  // The same model as Fable, for the accounts that Anthropic verified.
  mythos: { id: "claude-mythos-5-2", name: "Mythos 5.2", provider: "Anthropic", use: "only if you choose it", price: price(8, 40, 0.2), fast: price(16, 80, 0.4) },
} satisfies Record<string, ModelFacts>;

export type Model = keyof typeof facts;
export const models: Record<Model, ModelFacts> = facts;
export const modelNames = Object.keys(facts) as [Model, ...Model[]];

export const efforts = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof efforts)[number];

export type ClaudeChoice = { agent: "claude"; model: Model; effort: Effort; fast: boolean };
// Without a model OpenCode uses the one it picks itself. It has no effort or fast mode here.
export type OpenCodeChoice = { agent: "opencode"; model: string | null; effort: null; fast: false };
export type ModelChoice = ClaudeChoice | OpenCodeChoice;
// What somebody asked for. The rest comes from the choice below it.
export type WantedModel = { agent?: Agent; model?: string | null; effort?: Effort | null; fast?: boolean };

// What a new thread uses when nobody chose.
export const defaultChoice: ClaudeChoice = { agent: "claude", model: "opus", effort: "medium", fast: false };

export class ModelChoiceError extends Error {}

const claudeModel = (name: string | null | undefined) => modelNames.find((known) => known === name);

// As OpenCode names them: the provider, and the model there.
export const openCodeModel = /^[\w.:@-]+(\/[\w.:@-]+)+$/;

// Each model belongs to one agent, so a model alone also says which one.
function agentOf(model: string | null | undefined): Agent | undefined {
  if (claudeModel(model)) return "claude";
  return model && openCodeModel.test(model) ? "opencode" : undefined;
}

function chooseOpenCode(base: ModelChoice, { model, effort, fast }: WantedModel): OpenCodeChoice {
  if (effort || fast) throw new ModelChoiceError("OpenCode has no effort or fast mode in anvil. Choose only its model.");
  if (typeof model === "string" && !openCodeModel.test(model)) {
    throw new ModelChoiceError(`There is no model named ${model}. Those of Claude are ${modelNames.join(", ")}, and those of OpenCode have a name such as opencode/big-pickle.`);
  }
  return { agent: "opencode", model: model === undefined && base.agent === "opencode" ? base.model : (model ?? null), effort: null, fast: false };
}

// Puts what was asked for on top of another choice. Another model starts with its own effort, and never fast by itself.
export function chooseModel(base: ModelChoice, wanted: WantedModel): ModelChoice {
  const agent = wanted.agent ?? agentOf(wanted.model) ?? base.agent;
  if (agent === "opencode") return chooseOpenCode(base, wanted);
  const before = base.agent === "claude" ? base : defaultChoice;
  const { effort, fast } = wanted;
  const model = wanted.model == null ? before.model : claudeModel(wanted.model);
  if (!model) throw new ModelChoiceError(`Claude has no model named ${wanted.model}. It has ${modelNames.join(", ")}.`);
  const { name, fast: hasFast } = models[model];
  if (fast && !hasFast) {
    const others = modelNames.filter((other) => models[other].fast);
    throw new ModelChoiceError(`${name} has no fast mode. Only ${others.map((other) => models[other].name).join(" and ")} have it (${others.join(", ")}).`);
  }
  const kept = model === before.model ? before : { effort: defaultChoice.effort, fast: false };
  return { agent: "claude", model, effort: effort ?? kept.effort, fast: fast ?? kept.fast };
}

export type StoredChoice = { agent?: string | null; model?: string | null; effort?: string | null; fast?: boolean | null };

// A choice as a table or a message has it. Null when it names no model of Claude and no other agent.
export function readChoice({ agent, model, effort, fast }: StoredChoice): ModelChoice | null {
  if ((agent ?? agentOf(model)) === "opencode") return { agent: "opencode", model: model ?? null, effort: null, fast: false };
  const known = claudeModel(model);
  if (!known) return null;
  return { agent: "claude", model: known, effort: efforts.find((level) => level === effort) ?? defaultChoice.effort, fast: fast === true };
}

// What people read. OpenCode names its models with their provider, and that is how it knows them.
export const modelName = (choice: ModelChoice) =>
  choice.agent === "claude" ? models[choice.model].name : (choice.model ?? "OpenCode default");
