import { WHOLE_PLAN, type PlanComment, type PlanSection } from "@anvil/server/plans/outline";

// What a review says: comments on sections, the answers that differ from the recommended ones, and a text on the whole plan.
export type PlanReview = { comments: PlanComment[]; answers: PlanComment[]; note: string };

const titleOf = (sections: PlanSection[], section: string) => sections.find(({ id }) => id === section)?.title ?? section;

// The comments that send a plan back, in the form that request_changes has over MCP too.
export const commentsOf = ({ comments, answers, note }: PlanReview, sections: PlanSection[]): PlanComment[] => [
  // With its question, because the thread shows a comment without its section.
  ...answers.map(({ section_id, text }) => ({ section_id, text: `${titleOf(sections, section_id)}\nAnswer: ${text}` })),
  ...comments,
  ...(note ? [{ section_id: WHOLE_PLAN, text: note }] : []),
];

// An approval has one note, so the comments and the answers go in it, each with the title of its section.
export function noteOf({ comments, answers, note }: PlanReview, sections: PlanSection[]) {
  const list = (title: string, items: PlanComment[]) =>
    items.length
      ? [`${title}\n${items.map(({ section_id, text }) => `- ${titleOf(sections, section_id)}\n  ${text.replaceAll("\n", "\n  ")}`).join("\n")}`]
      : [];
  return [
    ...(note ? [note] : []),
    ...list("These answers replace the recommended ones:", answers),
    ...list("Comments on the plan:", comments),
  ].join("\n\n");
}
