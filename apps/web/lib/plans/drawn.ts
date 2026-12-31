import { DRAWN_CLAIM, layoutByPlanType, type DependencyGraph, type PlanChanges, type PlanContent, type PlanDraft, type PlanSpec } from "./spec";
import { streamsOf } from "./streams";

const REASON = "It shows what each step waits for";
const LABEL = 60;

const shortened = (title: string) => (title.length > LABEL ? `${title.slice(0, LABEL - 1).trimEnd()}\u2026` : title);

function drawnFrom(steps: PlanContent["steps"]): DependencyGraph {
  const streams = streamsOf({ steps });
  return {
    layout: "dependency-graph",
    claim: DRAWN_CLAIM,
    nodes: streams.map(({ number, title, changes }) => ({ id: `S${number}`, label: shortened(title), kind: changes === null ? "check" : "change" })),
    edges: streams.flatMap(({ number, needs }) => needs.map((other): [string, string] => [`S${other}`, `S${number}`])),
  };
}

export const isDrawn = ({ diagram }: Pick<PlanSpec, "diagram">) => diagram.layout === "dependency-graph" && diagram.claim === DRAWN_CLAIM;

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
