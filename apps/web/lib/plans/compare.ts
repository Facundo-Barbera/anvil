import { afterText, decisionText, describeDiagram, drawFigure, layoutQuestions, layoutReason } from "@anvil/server/plans/render";
import type { Diagram, PlanSpec } from "@anvil/server/plans/spec";
import { isSmall, lanesOf, streamsOf } from "@anvil/server/plans/streams";

type Row = { label: string; text: string; onlyChanges?: boolean; before?: string };

// What a list of the plan says about a section in one line.
type Line =
  | { kind: "part" }
  | { kind: "details" }
  // The stream is null for a check that a flow does at the end.
  | { kind: "step"; stream: string | null; needs: number[]; asks: boolean; small: boolean }
  | { kind: "risk"; wayBack: string | null }
  | { kind: "question"; recommendation: string };

type Block = { id: string; name: string; number?: number; title: string; figure?: string; markdown?: string; rows: Row[]; line: Line };

export type SectionKind = Line["kind"];

export type ComparedSection<Kind extends SectionKind = SectionKind> = Omit<Block, "name" | "line"> & {
  line: Extract<Line, { kind: Kind }>;
  status: "same" | "changed" | "new" | "removed";
  previousId?: string;
  // Its number in the older version, when that was another one.
  was?: number;
};

const diagramBlock = (id: string, diagram: Diagram, reason = ""): Block => ({
  id,
  name: id,
  title: `Diagram: ${layoutQuestions[diagram.layout]}`,
  line: { kind: "part" },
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
});

const stepBlocks = (spec: PlanSpec): Block[] => {
  const streams = streamsOf(spec);
  const lanes = lanesOf(streams);
  return streams.map((stream, index) => {
    const { title, changes, check, needs, simple, owner_decides } = stream;
    return {
      ...numbered("Step", index),
      name: `step ${title}`,
      title,
      line: { kind: "step", stream: lanes.get(stream.number) ?? null, needs, asks: owner_decides !== undefined, small: isSmall(stream) },
      rows: [
        { label: "Title", text: title, onlyChanges: true },
        { label: "Changes", text: changes ?? "Nothing. This step only checks." },
        { label: "Check", text: check },
        { label: "Starts after", text: afterText(needs), onlyChanges: true },
        { label: "Size", text: simple ? "Small, for a smaller model" : "Not small", onlyChanges: true },
        { label: "Asks you first", text: owner_decides ? decisionText(owner_decides) : "" },
      ],
    };
  });
};

const blocks = (spec: PlanSpec): Block[] => [
  {
    id: "goal",
    name: "goal",
    title: "Goal",
    line: { kind: "part" },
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
    line: { kind: "details" as const },
    markdown: text,
    rows: [{ label: "Text", text, onlyChanges: true }],
  })),
  ...stepBlocks(spec),
  ...spec.risks.map(({ risk, way_back }, index) => ({
    ...numbered("Risk", index),
    name: `risk ${risk}`,
    title: risk,
    line: { kind: "risk" as const, wayBack: way_back },
    rows: [
      { label: "Risk", text: risk },
      { label: "Mitigation", text: way_back ?? "There is no way back." },
    ],
  })),
  ...spec.questions.map(({ question, recommendation }, index) => ({
    ...numbered("Question", index),
    name: `question ${question}`,
    title: question,
    line: { kind: "question" as const, recommendation },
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
  line: { kind: "part" },
  rows: [
    { label: "Plan title", text: spec.title },
    { label: "Type", text: spec.plan_type },
    { label: "Base commit", text: spec.identity.base_commit ?? "" },
  ],
});

function compareBlock(block: Block, old?: Block): ComparedSection {
  const { id, title, number, line, figure, markdown } = block;
  const rows = block.rows.map((row, index) => ({ ...row, before: old?.rows[index].text }));
  const changed = old !== undefined && rows.some(({ text, before }) => text !== before);
  return {
    id,
    previousId: old?.id,
    title,
    number,
    was: old && old.number !== number ? old.number : undefined,
    line,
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
      // Its number can belong to another one now.
      id: `removed-${block.id}`,
      previousId: block.id,
      status: "removed",
    })),
  ];
}
