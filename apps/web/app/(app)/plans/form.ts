import type { PlanContent, PlanDraft, PlanError, PlanSpec } from "@anvil/server/plans/index";
import { contentOf, isDrawn } from "@anvil/server/plans/drawn";
import { streamsOf } from "@anvil/server/plans/streams";

type SpecStep = PlanContent["steps"][number];

// A step knows the others by their key, because its number is another one as soon as a step moves.
export type FormStep = Pick<SpecStep, "title" | "changes" | "check"> & {
  key: string;
  after: string[];
  simple: boolean;
  decision: { question: string; choices: string[] } | null;
};

// What the editor shows. Everything that a person writes is there, also what is not finished.
export type PlanForm = Omit<PlanContent, "steps" | "details" | "diagram"> & {
  steps: FormStep[];
  details: NonNullable<PlanContent["details"]>;
  // The one the plan came with, as long as it is kept. Without one, anvil draws the steps.
  diagram?: PlanContent["diagram"];
};

const keyOf = () => crypto.randomUUID().slice(0, 8);

export const newStep = (after: string[]): FormStep => ({ key: keyOf(), title: "", changes: "", check: "", after, simple: false, decision: null });

export const emptyForm: PlanForm = {
  title: "",
  plan_type: "feature",
  goal: { summary: "", out_of_scope: "" },
  steps: [{ key: "first", title: "", changes: "", check: "", after: [], simple: false, decision: null }],
  details: [],
  risks: [],
  questions: [],
};

export function formOf(spec: PlanSpec): PlanForm {
  const { diagram, layout_reason, details = [], ...rest } = contentOf(spec);
  const drawn = isDrawn(spec);
  return {
    ...rest,
    details,
    ...(!drawn && { diagram, layout_reason }),
    // An older plan can leave out what a step waits for. A flow then finds it out, and here it can be read and changed.
    steps: streamsOf(spec).map(({ number, needs, title, changes, check, simple, owner_decides }) => ({
      key: `step-${number}`,
      title,
      changes,
      check,
      after: needs.map((need) => `step-${need}`),
      simple: simple ?? false,
      decision: owner_decides ?? null,
    })),
  };
}

export function draftOf({ steps, details, diagram, layout_reason, ...rest }: PlanForm): PlanDraft {
  const numberOf = new Map(steps.map(({ key }, index) => [key, index + 1]));
  return {
    ...rest,
    ...(diagram && { diagram, layout_reason }),
    ...(details.length > 0 && { details }),
    steps: steps.map(({ title, changes, check, after, simple, decision }) => ({
      title,
      changes,
      check,
      after: after.flatMap((key) => numberOf.get(key) ?? []).sort((one, other) => one - other),
      ...(simple && { simple }),
      ...(decision && { owner_decides: decision }),
    })),
  };
}

const places: Record<string, string> = {
  title: "Title",
  plan_type: "Type",
  "goal.summary": "Goal",
  "goal.out_of_scope": "Out of scope",
  steps: "Steps",
};
const lists: Record<string, string> = { steps: "Step", risks: "Risk", questions: "Question", details: "Section" };
const fields: Record<string, string> = {
  title: "title", changes: "what it changes", check: "how it is checked", after: "what it waits for", owner_decides: "your decision",
  risk: "risk", way_back: "way back", question: "question", recommendation: "recommendation", text: "text",
};

// Where a mistake is, in the words of the editor.
export function placeOf({ path }: PlanError) {
  const [list, number, field] = path.split(".");
  if (places[path]) return places[path];
  if (lists[list] && number) return `${lists[list]} ${Number(number) + 1}${fields[field] ? `, ${fields[field]}` : ""}`;
  return list.includes("diagram") || list === "layout_reason" ? "Diagram" : "Plan";
}
