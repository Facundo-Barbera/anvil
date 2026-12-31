import { chooseModel, efforts, modelNames, models, type Effort, type Model, type ModelChoice as Chosen } from "@anvil/protocol";
import { ChoicesMenu, type Choices } from "@anvil/ui/choices-menu";
import { inWords } from "./threads/format";

// noCredits is that of the Claude account that will do the work.
type Props = { value: Chosen; onChange: (choice: Chosen) => void; noCredits?: boolean };

const dollars = ({ input, output }: { input: number; output: number }) => `$${input} / $${output}`;

const providers = [...new Set(modelNames.map((name) => models[name].provider))];

// What runs, whatever was chosen or saved. The choice itself is kept, for an account that has the credits.
export const usable = (choice: Chosen, noCredits?: boolean): Chosen => (noCredits && choice.fast ? { ...choice, fast: false } : choice);

// The model, how much it thinks and how fast it answers, as one menu.
export function modelChoices({ value, onChange, noCredits }: Props): Choices {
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
      note: note(),
      on: runs.fast,
      onChange: fast && !noCredits ? (on) => onChange({ ...value, fast: on }) : undefined,
    },
    note: "API prices per million tokens, read / written",
  };
}

export function ModelChoice({ label = "Model", className, ...props }: Props & { label?: string; className?: string }) {
  return <ChoicesMenu label={label} {...modelChoices(props)} className={className} />;
}
