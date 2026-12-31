import { layoutQuestions } from "./render";
import type { PlanSpec } from "./spec";

export type PlanSection = { id: string; title: string };

export const listSections = (spec: PlanSpec): PlanSection[] => [
  { id: "identity", title: "Title and identity" },
  { id: "goal", title: "Goal" },
  { id: "diagram", title: `Diagram: ${layoutQuestions[spec.diagram.layout]}` },
  ...(spec.second_diagram
    ? [{ id: "diagram-2", title: `Second diagram: ${layoutQuestions[spec.second_diagram.layout]}` }]
    : []),
  ...(spec.details ?? []).map(({ title }, index) => ({ id: `details-${index + 1}`, title })),
  { id: "steps", title: "Steps" },
  ...spec.steps.map(({ title }, index) => ({ id: `step-${index + 1}`, title: `Step ${index + 1}: ${title}` })),
  { id: "risks", title: "Risks" },
  ...spec.risks.map(({ risk }, index) => ({ id: `risk-${index + 1}`, title: `Risk ${index + 1}: ${risk}` })),
  { id: "questions", title: "Questions" },
  ...spec.questions.map(({ question }, index) => ({
    id: `question-${index + 1}`,
    title: `Question ${index + 1}: ${question}`,
  })),
];

const numbered = (title: string, items: string[]) =>
  items.length ? [`${title}:`, ...items.map((item, index) => `${index + 1}. ${item}`)] : [`${title}: none`];

export const summarize = (spec: PlanSpec) =>
  [
    spec.title,
    `Goal: ${spec.goal.summary}`,
    `Out of scope: ${spec.goal.out_of_scope}`,
    ...(spec.details?.length ? numbered("Details", spec.details.map(({ title }) => title)) : []),
    ...numbered("Steps", spec.steps.map(({ title }) => title)),
    ...numbered("Risks", spec.risks.map(({ risk, way_back }) => `${risk} Way back: ${way_back ?? "none"}`)),
    ...numbered(
      "Questions",
      spec.questions.map(({ question, recommendation }) => `${question} Recommendation: ${recommendation}`),
    ),
  ].join("\n");

export const WHOLE_PLAN = "plan";

export type PlanComment = { section_id: string; text: string };
