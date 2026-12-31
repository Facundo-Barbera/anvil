import { z } from "zod";
import { iconNames } from "./icons";
import { findEmoji } from "./text";

export const layoutNames = {
  "dependency-graph": "Dependency graph",
  timeline: "Timeline",
  architecture: "Architecture diagram",
  sequence: "Sequence",
  "before-after": "Before and after",
  "change-map": "Change map",
} as const;

export type LayoutName = keyof typeof layoutNames;

export const layoutByPlanType = {
  feature: "dependency-graph",
  research: "dependency-graph",
  refactor: "dependency-graph",
  migration: "timeline",
  rollout: "timeline",
  infrastructure: "architecture",
  integration: "sequence",
  protocol: "sequence",
  replacement: "before-after",
  "api-change": "before-after",
  fix: "change-map",
  "small-change": "change-map",
} as const satisfies Record<string, LayoutName>;

export type PlanType = keyof typeof layoutByPlanType;

// A diagram with these words was drawn by anvil from the steps, so it is drawn again whenever they change. See drawn.ts.
export const DRAWN_CLAIM = "The steps, and what each one waits for";

const planTypes = Object.keys(layoutByPlanType) as [PlanType, ...PlanType[]];

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1, "Write something here")
    .max(max, `Use at most ${max} characters`)
    .refine((value) => !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(value), "Use one line of plain text without control characters")
    .refine((value) => !findEmoji(value), "Emojis are not allowed");

const sentence = (max: number) =>
  text(max).refine((value) => !/[.!?]\s+\p{Lu}/u.test(value), "Write exactly one sentence");

const markdown = z
  .string()
  .trim()
  .min(1, "Write something here")
  .max(12_000, "Use at most 12000 characters")
  .refine((value) => !/[^\P{C}\n\t]/u.test(value), "Use plain text without control characters")
  .refine((value) => !findEmoji(value), "Emojis are not allowed");

const id = z.string().regex(/^[A-Za-z0-9_-]{1,16}$/, "Use 1 to 16 letters, digits, hyphens or underscores");

const dependencyGraph = z.strictObject({
  layout: z.literal("dependency-graph"),
  claim: sentence(160),
  nodes: z
    .array(z.strictObject({ id, label: text(60), kind: z.enum(["new", "change", "check"]) }))
    .min(1),
  edges: z.array(z.tuple([id, id])),
});

const timeline = z.strictObject({
  layout: z.literal("timeline"),
  claim: sentence(160),
  unit: text(12),
  length: z.int().min(1).max(52),
  lanes: z
    .array(
      z.strictObject({
        name: text(40),
        bars: z
          .array(
            z.strictObject({
              from: z.int().min(0),
              to: z.int().min(1),
              label: text(60),
              kind: z.enum(["change", "migrate", "verify"]).default("change"),
            }),
          )
          .min(1),
      }),
    )
    .min(1),
  gate: z
    .strictObject({ at: z.int().min(0), label: text(60) })
    .nullable()
    .describe("The moment that is hard to undo, or null when there is none"),
});

const architecture = z.strictObject({
  layout: z.literal("architecture"),
  claim: sentence(160),
  groups: z.array(z.strictObject({ label: text(40), nodes: z.array(id).min(1) })).default([]),
  nodes: z
    .array(
      z.strictObject({
        id,
        label: text(40),
        icon: z.enum(iconNames),
        col: z.int().min(0).max(9),
        row: z.int().min(0).max(9),
        kind: z.enum(["new", "change", "unchanged"]).default("unchanged"),
      }),
    )
    .min(1),
  edges: z
    .array(
      z.union([z.tuple([id, id, text(24)]), z.tuple([id, id, text(24), z.literal("new")])], {
        error: 'Write an edge as [from, to, label] or [from, to, label, "new"], with a label of up to 24 characters',
      }),
    ),
});

const diagram = z.discriminatedUnion("layout", [dependencyGraph, timeline, architecture]);

export const planSpec = z.strictObject({
  title: text(120),
  plan_type: z.enum(planTypes),
  identity: z.strictObject({
    thread_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "Use 1 to 64 letters, digits, hyphens or underscores"),
    plan_version: z.int().min(1),
    base_commit: z
      .string()
      .regex(/^[0-9a-f]{7,64}$/, "Use a lowercase hexadecimal commit hash")
      .optional(),
  }),
  goal: z.strictObject({ summary: sentence(300), out_of_scope: sentence(300) }),
  diagram,
  layout_reason: sentence(200)
    .optional()
    .describe("Required when the diagram is not the usual layout for the plan type"),
  second_diagram: diagram.optional().describe("Only with a different layout, so it answers a different question"),
  details: z
    .array(z.strictObject({ title: text(120), text: markdown }))
    .max(12)
    .optional()
    .describe(
      "Sections in Markdown, in order, for what does not fit in the other fields, such as the findings of a research. Use ### headings, tables, code blocks with their language, and ```mermaid blocks for diagrams: flowchart, sequenceDiagram, stateDiagram-v2, erDiagram, classDiagram or gantt. Keep the labels short and give them no colors. Pictures and raw HTML are not shown",
    ),
  steps: z
    .array(
      z.strictObject({
        title: text(120).describe("What the step does, in a few words. The plan shows each step in one line, and the rest when it is opened"),
        changes: text(400).nullable().describe("What the step changes, or null when it changes nothing"),
        check: text(400),
        after: z
          .array(z.int().min(1))
          .optional()
          .describe(
            "Numbers, from 1, of the steps whose result this one cannot start without. Steps run in parallel by default: the plan can run as a flow, where each step is a thread of its own, and all that do not wait for each other run at the same time. So give [] for every independent step, and list only true prerequisites, such as a step that makes the code this one builds on or that changes the same files. The order of the list is no reason to wait. Give it in every step",
          ),
        simple: z.boolean().optional().describe("true for small work without hard decisions, which a smaller model does in a flow"),
        owner_decides: z
          .strictObject({ question: text(400), choices: z.array(text(60)).min(2) })
          .optional()
          .describe("Only for a decision that has to be the owner's and cannot be taken with the approval: a flow asks it before this step"),
      }),
    )
    .min(1),
  risks: z
    .array(
      z.strictObject({
        risk: text(400),
        way_back: text(400).nullable().describe("How to undo it, or null when there is no way back"),
      }),
    ),
  questions: z.array(
    z.strictObject({
      question: text(400),
      recommendation: text(400).describe("Your answer, written as a decision. The owner finds it filled in, and it holds unless they write another one"),
    }),
  ),
});

export const planContent = planSpec.omit({ identity: true });

// For who writes a plan by hand. Without a diagram anvil draws one from the steps, see drawn.ts.
const drawnForYou = "Leave it out and anvil draws what each step waits for, from after in the steps";
export const planDraft = planContent.extend({ diagram: diagram.optional().describe(drawnForYou) });

// What changes in a plan that is there already.
export const planChanges = planContent.partial().extend({
  second_diagram: diagram.nullable().optional().describe("null takes it away"),
});

export type PlanSpec = z.infer<typeof planSpec>;
export type PlanContent = z.infer<typeof planContent>;
export type PlanDraft = z.infer<typeof planDraft>;
export type PlanChanges = z.infer<typeof planChanges>;
export type Diagram = PlanSpec["diagram"];
export type DependencyGraph = Extract<Diagram, { layout: "dependency-graph" }>;
export type Timeline = Extract<Diagram, { layout: "timeline" }>;
export type Architecture = Extract<Diagram, { layout: "architecture" }>;

export const planJsonSchema = () => z.toJSONSchema(planContent, { io: "input" }) as Record<string, unknown>;
