// USD per million tokens at the API of Anthropic. The estimates use these, and no plan is billed with them.
type Price = { input: number; cached: number; write5m: number; write1h: number; output: number };

// What goes to the cache costs 1.25 times the input for 5 minutes, and twice the input for an hour.
const price = (input: number, output: number, cached: number): Price => ({ input, cached, write5m: input * 1.25, write1h: input * 2, output });

type ModelFacts = { id: string; name: string; provider: string; use: string; price: Price; fast: Price | null };

// The models that a person or a bot can choose. The names stay when a version changes, because recipes and bots use them.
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

export type ModelChoice = { model: Model; effort: Effort; fast: boolean };
// What somebody asked for. The rest comes from the choice below it.
export type WantedModel = Partial<ModelChoice>;

// What a new thread uses when nobody chose.
export const defaultChoice: ModelChoice = { model: "opus", effort: "medium", fast: false };

export class ModelChoiceError extends Error {}

// Puts what was asked for on top of another choice. Another model starts with its own effort, and never fast by itself.
export function chooseModel(base: ModelChoice, { model = base.model, effort, fast }: WantedModel): ModelChoice {
  const { name, fast: hasFast } = models[model];
  if (fast && !hasFast) {
    const others = modelNames.filter((other) => models[other].fast);
    throw new ModelChoiceError(`${name} has no fast mode. Only ${others.map((other) => models[other].name).join(" and ")} have it (${others.join(", ")}).`);
  }
  const kept = model === base.model ? base : { effort: defaultChoice.effort, fast: false };
  return { model, effort: effort ?? kept.effort, fast: fast ?? kept.fast };
}

export type StoredChoice = { model?: string | null; effort?: string | null; fast?: boolean | null };

// A choice as a table or a message has it. Null when it names no model. One that anvil does not know is never taken for
// another.
export function readChoice({ model, effort, fast }: StoredChoice): ModelChoice | null {
  if (!model) return null;
  const known = modelNames.find((name) => name === model);
  if (!known) throw new ModelChoiceError(`anvil does not know the model "${model}", so nothing runs with it. Choose one of ${modelNames.join(", ")}.`);
  const level = efforts.find((name) => name === (effort ?? defaultChoice.effort));
  if (!level) throw new ModelChoiceError(`anvil does not know the effort "${effort}". Choose one of ${efforts.join(", ")}.`);
  return { model: known, effort: level, fast: fast === true };
}

// What a worker gets: the id that the provider gives the model. The worker has no list of models, so it can run one that
// is newer than itself.
export type ModelToRun = { modelId: string; effort: Effort; fast: boolean };

export const toRun = ({ model, effort, fast }: ModelChoice): ModelToRun => ({ modelId: models[model].id, effort, fast });

// Null when something is missing or not understood. Nobody may put another model in its place.
export function readModelToRun(value: unknown): ModelToRun | null {
  const { modelId, effort, fast } = (value ?? {}) as Partial<Record<keyof ModelToRun, unknown>>;
  const level = efforts.find((name) => name === effort);
  return typeof modelId === "string" && modelId && level && typeof fast === "boolean" ? { modelId, effort: level, fast } : null;
}
