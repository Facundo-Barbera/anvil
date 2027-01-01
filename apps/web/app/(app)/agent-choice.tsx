import { agentNames, agents, type Agent, type AgentModel, type ModelChoice } from "@anvil/protocol";
import { Choice } from "@anvil/ui/choice";
import { ChoicesMenu, type Choices } from "@anvil/ui/choices-menu";
import type { ClaudeAccount, OfferedModels } from "@/lib/claude/accounts";
import { inWords } from "./threads/format";

const makers: Record<Agent, string> = { claude: "Anthropic", opencode: "open source, with free models" };

type Props = { label?: string; value: Agent; onChange: (agent: Agent) => void; className?: string };

// Which program does the work.
export function AgentChoice({ label = "Agent", value, onChange, className }: Props) {
  return (
    <Choice
      label={label}
      value={value}
      onChange={(agent) => onChange(agent as Agent)}
      options={agents.map((agent) => ({ value: agent, label: agentNames[agent], note: makers[agent] }))}
      className={className}
    />
  );
}

// What OpenCode offers on an account, or without one. Its own models start with its name, which already shows next to them.
export const offeredOn = (offered: OfferedModels[], account: Pick<ClaudeAccount, "id"> | undefined) =>
  (offered.find(({ claude_account_id }) => claude_account_id === (account?.id ?? null))?.models ?? []).map(({ id, name }) => ({ id, name: name.replace(/^OpenCode \/ /, "") }));

const nameOf = (models: AgentModel[], id: string) => models.find((model) => model.id === id)?.name ?? id;

// The model that the next turn of a thread uses.
export const modelInWords = ({ agent, agentModel, choice }: { agent: Agent; agentModel: string | null; choice: ModelChoice }, models: AgentModel[]) =>
  agent === "claude" ? inWords(choice) : agentModel ? nameOf(models, agentModel) : "default model";

// `saved` is what it uses when nothing is chosen here. Only without one can OpenCode take the model that it likes.
export type OpenCode = { saved: string | null; models: AgentModel[] };
type OpenCodeProps = OpenCode & { value: string | null; onChange: (model: string | null) => void };

const ITS_OWN = "";

export function openCodeChoices({ saved, models, value, onChange }: OpenCodeProps): Choices {
  // One that is no longer offered still says what is chosen.
  const known = !value || models.some(({ id }) => id === value) ? models : [{ id: value, name: value }, ...models];
  return {
    shown: value ? nameOf(models, value) : "Default model",
    groups: [
      {
        label: agentNames.opencode,
        value: value ?? ITS_OWN,
        options: [...(saved ? [] : [{ value: ITS_OWN, label: "Default model", note: "OpenCode chooses" }]), ...known.map(({ id, name }) => ({ value: id, label: name }))],
        onChange: (model) => onChange(model || null),
      },
    ],
    note: models.length ? "What OpenCode offered when it last worked with this account" : "The other models show here after the first thread with OpenCode",
  };
}

export function OpenCodeModel({ label = "Model", className, ...props }: OpenCodeProps & { label?: string; className?: string }) {
  return <ChoicesMenu label={label} {...openCodeChoices(props)} className={className} />;
}
