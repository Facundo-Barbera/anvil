import { layoutByPlanType, type DependencyGraph, type PlanChanges, type PlanContent, type PlanDraft, type PlanSpec } from "./spec";
import { streamsOf, wavesOf } from "./streams";

// A diagram with these words was drawn here, so it is drawn again whenever the steps change.
const CLAIM = "The steps, and what each one waits for";
const REASON = "It shows what each step waits for";
const LABEL = 60;

const shortened = (title: string) => (title.length > LABEL ? `${title.slice(0, LABEL - 1).trimEnd()}\u2026` : title);

const goesInOrder = (streams: ReturnType<typeof streamsOf>) => {
  try {
    return wavesOf(streams).length > 0;
  } catch {
    return false;
  }
};

function drawnFrom(steps: PlanContent["steps"]): DependencyGraph {
  const streams = streamsOf({ steps });
  // Steps that wait for each other, or for one that is not there, are a mistake of the steps, and are told there.
  const known = (number: number) => number >= 1 && number <= steps.length;
  const ordered = streams.every(({ needs }) => needs.every(known)) && goesInOrder(streams);
  return {
    layout: "dependency-graph",
    claim: CLAIM,
    nodes: streams.map(({ number, title, changes }) => ({ id: `S${number}`, label: shortened(title), kind: changes === null ? "check" : "change" })),
    edges: ordered ? streams.flatMap(({ number, needs }) => [...new Set(needs)].map((other): [string, string] => [`S${other}`, `S${number}`])) : [],
  };
}

export const isDrawn = ({ diagram }: Pick<PlanSpec, "diagram">) => diagram.layout === "dependency-graph" && diagram.claim === CLAIM;

export function withDiagram({ diagram, layout_reason, ...draft }: PlanDraft): PlanContent {
  if (diagram) return { ...draft, diagram, layout_reason };
  const unusual = layoutByPlanType[draft.plan_type] !== "dependency-graph";
  return { ...draft, diagram: drawnFrom(draft.steps), ...(unusual && { layout_reason: REASON }) };
}

export function contentOf(spec: PlanSpec): PlanContent {
  const content: PlanContent & Partial<PlanSpec> = { ...spec };
  delete content.identity;
  return content;
}

// What is left out stays as it is.
export function withChanges(spec: PlanSpec, { second_diagram, ...changes }: PlanChanges): PlanContent {
  const { diagram, layout_reason, second_diagram: second, ...before } = contentOf(spec);
  return withDiagram({
    ...before,
    ...(!isDrawn(spec) && { diagram, layout_reason }),
    second_diagram: second_diagram === undefined ? second : (second_diagram ?? undefined),
    ...changes,
  });
}
