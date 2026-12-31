import { afterText, decisionText, describeDiagram, drawFigure, layoutQuestions, layoutReason } from "./render";
import type { Diagram, PlanSpec } from "./spec";

type Row = { label: string; text: string; onlyChanges?: boolean; before?: string };

type Block = { id: string; name: string; number?: number; title: string; figure?: string; markdown?: string; rows: Row[] };

export type ComparedSection = Omit<Block, "name" | "number"> & {
  status: "same" | "changed" | "new" | "removed";
  previousId?: string;
};

const diagramBlock = (id: string, diagram: Diagram, reason = ""): Block => ({
  id,
  name: id,
  title: `Diagram: ${layoutQuestions[diagram.layout]}`,
  figure: drawFigure(id, diagram, reason),
  rows: [
    { label: "Shows", text: diagram.claim, onlyChanges: true },
    { label: "Parts", text: describeDiagram(diagram).join("\n"), onlyChanges: true },
    { label: "Layout", text: reason, onlyChanges: true },
  ],
});

const numbered = (kind: "Step" | "Risk" | "Question", index: number) => ({
  id: `${kind.toLowerCase()}-${index + 1}`,
  number: index + 1,
  title: `${kind} ${index + 1}`,
});

const blocks = (spec: PlanSpec): Block[] => [
  {
    id: "goal",
    name: "goal",
    title: "Goal",
    rows: [
      { label: "Goal", text: spec.goal.summary },
      { label: "Not included", text: spec.goal.out_of_scope },
    ],
  },
  diagramBlock("diagram", spec.diagram, layoutReason(spec)),
  ...(spec.second_diagram ? [diagramBlock("diagram-2", spec.second_diagram)] : []),
  ...(spec.details ?? []).map(({ title, text }, index) => ({
    id: `details-${index + 1}`,
    name: `details ${title}`,
    title,
    markdown: text,
    rows: [{ label: "Text", text, onlyChanges: true }],
  })),
  ...spec.steps.map(({ title, changes, check, after, simple, owner_decides }, index) => {
    const step = numbered("Step", index);
    return {
      ...step,
      name: `step ${title}`,
      title: `${step.title}: ${title}`,
      rows: [
        { label: "Title", text: title, onlyChanges: true },
        { label: "Changes", text: changes ?? "Nothing. This step only checks." },
        { label: "Check", text: check },
        { label: "Starts after", text: after ? afterText(after) : "" },
        { label: "Size", text: simple ? "Small, for a smaller model" : "" },
        { label: "Asks you first", text: owner_decides ? decisionText(owner_decides) : "" },
      ],
    };
  }),
  ...spec.risks.map(({ risk, way_back }, index) => ({
    ...numbered("Risk", index),
    name: `risk ${risk}`,
    rows: [
      { label: "Risk", text: risk },
      { label: "Way back", text: way_back ?? "There is no way back." },
    ],
  })),
  ...spec.questions.map(({ question, recommendation }, index) => ({
    ...numbered("Question", index),
    name: `question ${question}`,
    rows: [
      { label: "Question", text: question },
      { label: "Suggested", text: recommendation },
    ],
  })),
];

const identity = (spec: PlanSpec): Block => ({
  id: "identity",
  name: "identity",
  title: "Title and identity",
  rows: [
    { label: "Plan title", text: spec.title },
    { label: "Type", text: spec.plan_type },
    { label: "Base commit", text: spec.identity.base_commit ?? "" },
  ],
});

function compareBlock(block: Block, old?: Block): ComparedSection {
  const { id, title, figure, markdown } = block;
  const rows = block.rows.map((row, index) => ({ ...row, before: old?.rows[index].text }));
  const changed = old !== undefined && rows.some(({ text, before }) => text !== before);
  return {
    id,
    previousId: old?.id,
    title: old && old.number !== block.number ? `${title} (was ${old.number})` : title,
    status: changed ? "changed" : "same",
    figure,
    markdown,
    rows: rows.filter(({ text, before, onlyChanges }) =>
      onlyChanges ? before !== undefined && before !== text : text || before,
    ),
  };
}

export function comparePlans(now: PlanSpec, old?: PlanSpec): ComparedSection[] {
  if (!old) return blocks(now).map((block) => compareBlock(block));

  const left = blocks(old);
  const take = (matches: (block: Block) => boolean) => {
    const index = left.findIndex(matches);
    return index === -1 ? undefined : left.splice(index, 1)[0];
  };
  const current = blocks(now);
  const sameName = current.map(({ name }) => take((block) => block.name === name));
  const compared = current.map((block, index): ComparedSection => {
    const previous = sameName[index] ?? take(({ id }) => id === block.id);
    return previous ? compareBlock(block, previous) : { ...compareBlock(block), status: "new" };
  });
  const about = compareBlock(identity(now), identity(old));

  return [
    ...(about.status === "changed" ? [about] : []),
    ...compared,
    ...left.map((block): ComparedSection => ({
      ...compareBlock(block),
      previousId: block.id,
      status: "removed",
    })),
  ];
}
