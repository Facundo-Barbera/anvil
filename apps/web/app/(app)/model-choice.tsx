import { chooseModel, efforts, modelNames, models, type Effort, type Model, type ModelChoice as Chosen } from "@anvil/protocol";
import { ChoicesMenu, type Choices } from "@anvil/ui/choices-menu";
import { inWords } from "./threads/format";

type Props = { value: Chosen; onChange: (choice: Chosen) => void };

const dollars = ({ input, output }: { input: number; output: number }) => `$${input} / $${output}`;

const providers = [...new Set(modelNames.map((name) => models[name].provider))];

// The model, how much it thinks and how fast it answers, as one menu.
export function modelChoices({ value, onChange }: Props): Choices {
  const { name, fast } = models[value.model];
  return {
    shown: inWords(value),
    groups: [
      ...providers.map((provider) => ({
        label: provider,
        value: value.model,
        options: modelNames
          .filter((model) => models[model].provider === provider)
          .map((model) => ({ value: model, label: models[model].name, note: `${models[model].use}, ${dollars(models[model].price)}` })),
        onChange: (model: string) => onChange(chooseModel(value, { model: model as Model })),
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
      note: fast ? `${dollars(fast)}. Paid with usage credits, also when the plan has usage left` : `Not available for ${name}`,
      on: value.fast,
      onChange: fast ? (on) => onChange({ ...value, fast: on }) : undefined,
    },
    note: "API prices per million tokens, read / written",
  };
}

export function ModelChoice({ label = "Model", className, ...props }: Props & { label?: string; className?: string }) {
  return <ChoicesMenu label={label} {...modelChoices(props)} className={className} />;
}
