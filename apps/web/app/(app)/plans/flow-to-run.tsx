import { chooseModel, models as facts, type ModelChoice as Chosen } from "@anvil/protocol";
import { Facts } from "@anvil/ui/facts";
import { Graph } from "@anvil/ui/graph";
import { StatusBadge } from "@anvil/ui/status-badge";
import { ArrowDown, Bot, Cog, GitBranch, Merge, MessageCircleQuestion, Pencil, Split } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FlowPreview } from "@/lib/plans/run";
import { ModelChoice, usable } from "../model-choice";

// Who does a step, always as an icon and words. A script that chooses its models itself does not say it.
const kinds = {
  agent: { icon: Bot, words: "Agent" },
  automation: { icon: Cog, words: "Automation" },
  decision: { icon: MessageCircleQuestion, words: "You decide" },
};
const unknown = { icon: Cog, words: "Set in its script" };
const kindOf = ({ kind }: FlowPreview["steps"][number]) => (kind ? kinds[kind] : unknown);

// Only the steps whose model is not what the recipe has.
export type ChangedModels = Record<string, Chosen>;

// Another model is another version of the recipe.
export const versionToRun = ({ version, changedVersion }: FlowPreview, changed: ChangedModels) =>
  Object.keys(changed).length ? (changedVersion ?? version) : version;

// What a step comes after. A loop goes back to it, so it does not wait for that one.
const linesTo = ({ lines }: FlowPreview, id: string) => lines.filter(({ to, kind }) => to === id && kind !== "loop");

// The steps in the order they can start. Those of one group can run at the same time.
function groupsOf(flow: FlowPreview) {
  const known = new Map<string, number>();
  const placeOf = (id: string): number => {
    const place = known.get(id) ?? Math.max(0, ...linesTo(flow, id).map(({ from }) => placeOf(from) + 1));
    known.set(id, place);
    return place;
  };
  const groups = Map.groupBy(flow.steps, ({ id }) => placeOf(id));
  return [...groups].sort(([a], [b]) => a - b).map(([, group]) => group);
}

const listed = new Intl.ListFormat("en");

const beforeOf = (flow: FlowPreview, id: string) =>
  linesTo(flow, id).flatMap(({ from }) => flow.steps.find((step) => step.id === from)?.label ?? []);

function afterWords(flow: FlowPreview, id: string) {
  const before = beforeOf(flow, id);
  if (!before.length) return "Starts right away";
  return `${before.length > 1 ? "Joins" : "After"} ${listed.format(before.map((label) => `“${label}”`))}`;
}

// What the steps of a group are to those before them: side by side, the place where branches meet, or the next one.
function headOf(flow: FlowPreview, group: FlowPreview["steps"]) {
  if (group.length > 1) return { icon: Split, words: `In parallel: ${group.length} branches` };
  const branches = beforeOf(flow, group[0]!.id).length;
  return branches > 1 ? { icon: Merge, words: `Join: ${branches} branches come together` } : { icon: ArrowDown, words: "One step" };
}

// `openCode` is its model in words, when OpenCode does the work. Then every step uses that one.
type Props = { flow: FlowPreview; work: Chosen; openCode?: string; models: ChangedModels; onChange: (models: ChangedModels) => void };

// The recipe that is going to run: its name and version, its steps as a graph, and the model of each one, to change.
export function FlowToRun({ flow, work, openCode, models, onChange }: Props) {
  const section = useRef<HTMLElement>(null);
  const [chosen, setChosen] = useState<string>();
  useEffect(() => section.current?.focus(), []);

  const planned = (id: string) => chooseModel(work, flow.models?.[id] ?? {});
  const modelOf = (id: string) => models[id] ?? planned(id);

  function change(id: string, next: Chosen) {
    const others = Object.fromEntries(Object.entries(models).filter(([step]) => step !== id));
    const { model, effort, fast } = planned(id);
    const same = next.model === model && next.effort === effort && next.fast === fast;
    onChange(same ? others : { ...others, [id]: next });
  }

  function modelWords(id: string) {
    if (openCode) return openCode;
    const { model, effort, fast } = usable(modelOf(id), flow.noCredits);
    return `${facts[model].name}, ${effort}${fast ? ", fast" : ""}`;
  }

  const version = versionToRun(flow, models);
  const groups = flow.models ? groupsOf(flow) : [];
  const widest = Math.max(0, ...groups.map(({ length }) => length));
  return (
    <section ref={section} tabIndex={-1} aria-label="The flow that will run" className="grid scroll-mt-4 gap-4 border-t pt-4 outline-none *:min-w-0">
      <h3>The flow that will run</h3>
      <div className="text-sm">
        <Facts
          items={[
            { label: "Recipe", value: flow.name },
            { label: "Version", value: flow.stored && version === flow.version ? `${version}, already stored` : `${version}, stored when you approve` },
            ...(groups.length ? [{ label: "In parallel", value: widest > 1 ? `Up to ${widest} steps side by side` : "None, each step waits for the one before" }] : []),
          ]}
        />
      </div>
      <Graph
        label="Steps of the flow"
        lines={flow.lines}
        chosen={chosen}
        onChoose={(id) => {
          setChosen(id);
          const step = section.current?.querySelector<HTMLElement>(`[data-step="${CSS.escape(id)}"]`);
          (step?.querySelector("button") ?? step)?.focus();
        }}
        nodes={flow.steps.map((step) => {
          const { icon, words } = kindOf(step);
          return { id: step.id, name: step.label, icon, state: words, time: step.kind === "agent" ? modelWords(step.id) : undefined };
        })}
      />
      {groups.length > 0 && (
        <ol aria-label="Who does each step" className="grid gap-4">
          {groups.map((group, index) => {
            const { icon: Icon, words } = headOf(flow, group);
            return (
              <li key={group[0]!.id} className="grid gap-2">
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Icon aria-hidden className="size-4 shrink-0" />
                  {index + 1}. {words}
                </p>
                <ul className="grid divide-y rounded-lg border">
                  {group.map((step, branch) => {
                    const { id, label, kind } = step;
                    const { icon, words } = kindOf(step);
                    return (
                      <li key={id} data-step={id} tabIndex={-1} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-2">
                        <div className="grid min-w-0 grow basis-64 gap-0.5">
                          {group.length > 1 && (
                            <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
                              <GitBranch aria-hidden className="size-4 shrink-0" />
                              Branch {branch + 1} of {group.length}
                            </span>
                          )}
                          <span className="font-medium wrap-anywhere">{label}</span>
                          <span className="text-sm text-muted-foreground wrap-anywhere">{afterWords(flow, id)}</span>
                        </div>
                        <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">
                          {models[id] && <StatusBadge icon={Pencil}>Changed</StatusBadge>}
                          <StatusBadge icon={icon}>{words}</StatusBadge>
                          {kind === "agent" &&
                            (openCode || flow.changedVersion === null ? (
                              <span className="text-sm">{modelWords(id)}</span>
                            ) : (
                              <ModelChoice label={`Model of ${label}`} value={modelOf(id)} onChange={(next) => change(id, next)} noCredits={flow.noCredits} className="max-w-full bg-tint text-foreground" />
                            ))}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </li>
            );
          })}
        </ol>
      )}
      {!openCode && flow.changedVersion === null && <p className="text-sm text-muted-foreground">Somebody edited this recipe, so its models are changed in its script, in Flows.</p>}
    </section>
  );
}
