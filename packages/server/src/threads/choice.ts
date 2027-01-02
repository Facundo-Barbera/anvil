import { chooseModel, readChoice, type ModelChoice, type StoredChoice, type WantedModel } from "@anvil/protocol";

// Threads from before the choice had a default of their own, and they keep it.
const earlier: ModelChoice = { agent: "claude", model: "sonnet", effort: "medium", fast: false };

// What the next turn of a thread uses.
export const choiceOf = (thread: StoredChoice) => readChoice(thread) ?? earlier;

export const wantsModel = ({ agent, model, effort, fast }: WantedModel) =>
  agent !== undefined || model !== undefined || effort !== undefined || fast !== undefined;

// Null when nothing was asked for, so that what is there stays as it is.
export const changedChoice = (base: ModelChoice, wanted: WantedModel) => (wantsModel(wanted) ? chooseModel(base, wanted) : null);

// As the functions of the database take it.
export const choiceArgs = (choice: ModelChoice | null) => ({
  p_agent: choice?.agent ?? null,
  p_model: choice?.model ?? null,
  p_effort: choice?.effort ?? null,
  p_fast: choice?.fast ?? null,
});
