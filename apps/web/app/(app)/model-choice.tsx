import { agentNames, agents, chooseModel, efforts, modelNames, models, type Agent, type AgentModel, type ClaudeChoice, type Effort, type ModelChoice as Chosen, type OpenCodeChoice } from "@anvil/protocol";
import { ChoicesMenu, type Choices } from "@anvil/ui/choices-menu";
import { inWords } from "./threads/format";

type Props = {
  value: Chosen;
  onChange: (choice: Chosen) => void;
  // That of the Claude account that will do the work.
  noCredits?: boolean;
  // The models that OpenCode has for the account that will do the work.
  offered: AgentModel[];
  // Whether the agent can be chosen too. What has begun keeps its own.
  anyAgent?: boolean;
};

const dollars = ({ input, output }: { input: number; output: number }) => `$${input} / $${output}`;

const providers = [...new Set(modelNames.map((name) => models[name].provider))];

// What runs, whatever was chosen or saved. The choice itself is kept, for an account that has the credits.
export const usable = (choice: Chosen, noCredits?: boolean): Chosen => (noCredits && choice.fast ? { ...choice, fast: false } : choice);

// OpenCode picks a model itself when nobody does.
const ANY = "";

function openCodeChoices({ value, onChange, offered }: Props & { value: OpenCodeChoice }): Choices {
  const { model } = value;
  const known = !model || offered.some(({ id }) => id === model) ? offered : [{ id: model, name: model }, ...offered];
  return {
    shown: inWords(value, offered),
    groups: [
      {
        label: agentNames.opencode,
        value: model ?? ANY,
        options: [{ value: ANY, label: "Default model", note: "OpenCode picks it" }, ...known.map(({ id, name }) => ({ value: id, label: name }))],
        onChange: (next) => onChange({ ...value, model: next === ANY ? null : next }),
      },
    ],
    note: offered.length ? "As OpenCode listed them in its last turn with this account" : "OpenCode says which models it has in its first turn, and then they show here",
  };
}

function claudeChoices({ value, onChange, noCredits }: Props & { value: ClaudeChoice }): Choices {
  const { name, fast } = models[value.model];
  const runs = usable(value, noCredits);
  const note = () => {
    if (!fast) return `Not available for ${name}`;
    if (noCredits) return "Requires usage credits on the Claude account";
    return `${dollars(fast)}. Paid with usage credits, also when the plan has usage left`;
  };
  return {
    shown: inWords(runs),
    groups: [
      ...providers.map((provider) => ({
        label: provider,
        value: value.model,
        options: modelNames
          .filter((model) => models[model].provider === provider)
          .map((model) => ({ value: model, label: models[model].name, note: `${models[model].use}, ${dollars(models[model].price)}` })),
        onChange: (model: string) => onChange(chooseModel(value, { model })),
      })),
      {
        label: "Effort",
        value: value.effort,
        options: efforts.map((effort) => ({ value: effort, label: effort })),
        onChange: (effort: string) => onChange({ ...value, effort: effort as Effort }),
      },
    ],
    toggle: {
      label: "Fast mode",
      note: note(),
      on: runs.fast,
      onChange: fast && !noCredits ? (on) => onChange({ ...value, fast: on }) : undefined,
    },
    note: "API prices per million tokens, read / written",
  };
}

// The agent and its model, and with Claude how much it thinks and how fast it answers, as one menu.
export function modelChoices(props: Props): Choices {
  const { value, onChange, anyAgent } = props;
  const choices = value.agent === "opencode" ? openCodeChoices({ ...props, value }) : claudeChoices({ ...props, value });
  if (!anyAgent) return choices;
  const agent = {
    label: "Agent",
    value: value.agent,
    options: agents.map((id) => ({ value: id, label: agentNames[id] })),
    onChange: (next: string) => onChange(chooseModel(value, { agent: next as Agent })),
  };
  return { ...choices, groups: [agent, ...choices.groups] };
}

export function ModelChoice({ label = "Model", className, ...props }: Props & { label?: string; className?: string }) {
  return <ChoicesMenu label={label} {...modelChoices(props)} className={className} />;
}
