import { chooseModel, models as facts, type ModelChoice as Chosen } from "@anvil/protocol";
import { Facts } from "@anvil/ui/facts";
import { Graph } from "@anvil/ui/graph";
import { StatusBadge } from "@anvil/ui/status-badge";
import { ArrowDown, Cog, MessageCircleQuestion, MessagesSquare, Pencil, Split } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FlowPreview } from "@/lib/plans/run";
import { ModelChoice, usable } from "../model-choice";

// Only the steps whose model is not what the recipe has.
export type ChangedModels = Record<string, Chosen>;

// Another model is another version of the recipe.
export const versionToRun = ({ version, changedVersion }: FlowPreview, changed: ChangedModels) =>
  Object.keys(changed).length ? (changedVersion ?? version) : version;

// The steps that have a thread, in the order they can start. Those of one group can run at the same time.
function groupsOf({ steps, lines, models }: FlowPreview) {
  const known = new Map<string, number>();
  const placeOf = (id: string): number => {
    const place = known.get(id) ?? Math.max(0, ...lines.filter(({ to }) => to === id).map(({ from }) => placeOf(from) + 1));
    known.set(id, place);
    return place;
  };
  const groups = Map.groupBy(steps.filter(({ id }) => models && id in models), ({ id }) => placeOf(id));
  return [...groups].sort(([a], [b]) => a - b).map(([, group]) => group);
}

function afterWords({ steps, lines }: FlowPreview, id: string) {
  const before = lines.flatMap(({ from, to }) => (to === id ? (steps.find((step) => step.id === from)?.label ?? []) : []));
  if (!before.length) return "Starts first";
  return `After ${before.length > 2 ? `${before.length} steps` : before.map((label) => `“${label}”`).join(" and ")}`;
}

type Props = { flow: FlowPreview; work: Chosen; models: ChangedModels; onChange: (models: ChangedModels) => void };

// The recipe that is going to run: its name and version, its steps as a graph, and the model of each one, to change.
export function FlowToRun({ flow, work, models, onChange }: Props) {
  const section = useRef<HTMLElement>(null);
  const [chosen, setChosen] = useState<string>();
  useEffect(() => section.current?.focus(), []);

  const planned = (id: string) => chooseModel(work, flow.models?.[id] ?? {});
  const modelOf = (id: string) => models[id] ?? planned(id);
  const hasThread = (id: string) => flow.models !== null && id in flow.models;

  function change(id: string, next: Chosen) {
    const others = Object.fromEntries(Object.entries(models).filter(([step]) => step !== id));
    const { model, effort, fast } = planned(id);
    const same = next.model === model && next.effort === effort && next.fast === fast;
    onChange(same ? others : { ...others, [id]: next });
  }

  function lookOf(id: string) {
    if (hasThread(id)) {
      const { model, effort, fast } = usable(modelOf(id), flow.noCredits);
      return { icon: MessagesSquare, state: facts[model].name, time: `${effort}${fast ? ", fast" : ""}` };
    }
    if (id.endsWith("/decide")) return { icon: MessageCircleQuestion, state: "You decide" };
    return { icon: Cog, state: flow.models ? "No model" : "Set in its script" };
  }

  const version = versionToRun(flow, models);
  return (
    <section ref={section} tabIndex={-1} aria-label="The flow that will run" className="grid scroll-mt-4 gap-4 border-t pt-4 outline-none *:min-w-0">
      <h3>The flow that will run</h3>
      <div className="text-sm">
        <Facts
          items={[
            { label: "Recipe", value: flow.name },
            { label: "Version", value: flow.stored && version === flow.version ? `${version}, already stored` : `${version}, stored when you approve` },
          ]}
        />
      </div>
      <Graph
        label="Steps of the flow"
        lines={flow.lines}
        chosen={chosen}
        onChoose={(id) => {
          setChosen(id);
          section.current?.querySelector<HTMLElement>(`[data-step="${CSS.escape(id)}"] button`)?.focus();
        }}
        nodes={flow.steps.map(({ id, label }) => ({ id, name: label, ...lookOf(id) }))}
      />
      {flow.models ? (
        <ol aria-label="Model of each step" className="grid gap-4">
          {groupsOf(flow).map((group, index) => {
            const Icon = group.length > 1 ? Split : ArrowDown;
            return (
              <li key={group[0]!.id} className="grid gap-2">
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Icon aria-hidden className="size-4 shrink-0" />
                  {index + 1}. {group.length > 1 ? `At the same time: ${group.length} steps` : "One step alone"}
                </p>
                <ul className="grid divide-y rounded-lg border">
                  {group.map(({ id, label }) => (
                    <li key={id} data-step={id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-2">
                      <div className="grid min-w-0 grow basis-64 gap-0.5">
                        <span className="font-medium wrap-anywhere">{label}</span>
                        <span className="text-sm text-muted-foreground wrap-anywhere">{afterWords(flow, id)}</span>
                      </div>
                      <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">
                        {models[id] && <StatusBadge icon={Pencil}>Changed</StatusBadge>}
                        {flow.changedVersion === null ? (
                          <span className="text-sm">{lookOf(id).state}, {lookOf(id).time}</span>
                        ) : (
                          <ModelChoice label={`Model of ${label}`} value={modelOf(id)} onChange={(next) => change(id, next)} noCredits={flow.noCredits} className="max-w-full bg-tint text-foreground" />
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </li>
            );
          })}
        </ol>
      ) : null}
      {flow.changedVersion === null && <p className="text-sm text-muted-foreground">Somebody edited this recipe, so its models are changed in its script, in Flows.</p>}
    </section>
  );
}
