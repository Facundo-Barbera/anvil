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

const planTypes = Object.keys(layoutByPlanType) as [PlanType, ...PlanType[]];

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(value), "Use one line of plain text without control characters")
    .refine((value) => !findEmoji(value), "Emojis are not allowed");

const sentence = (max: number) =>
  text(max).refine((value) => !/[.!?]\s+\p{Lu}/u.test(value), "Write exactly one sentence");

const id = z.string().regex(/^[A-Za-z0-9_-]{1,16}$/, "Use 1 to 16 letters, digits, hyphens or underscores");

const dependencyGraph = z.strictObject({
  layout: z.literal("dependency-graph"),
  claim: sentence(160),
  nodes: z
    .array(z.strictObject({ id, label: text(60), kind: z.enum(["new", "change", "check"]) }))
    .min(1)
    .max(30),
  edges: z.array(z.tuple([id, id])).max(60),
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
          .min(1)
          .max(20),
      }),
    )
    .min(1)
    .max(12),
  gate: z
    .strictObject({ at: z.int().min(0), label: text(60) })
    .nullable()
    .describe("The moment that is hard to undo, or null when there is none"),
});

const architecture = z.strictObject({
  layout: z.literal("architecture"),
  claim: sentence(160),
  groups: z.array(z.strictObject({ label: text(40), nodes: z.array(id).min(1) })).max(10).default([]),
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
    .min(1)
    .max(40),
  edges: z
    .array(
      z.union([z.tuple([id, id, text(24)]), z.tuple([id, id, text(24), z.literal("new")])], {
        error: 'Write an edge as [from, to, label] or [from, to, label, "new"], with a label of up to 24 characters',
      }),
    )
    .max(60),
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
  steps: z
    .array(
      z.strictObject({
        title: text(120),
        changes: text(400).nullable().describe("What the step changes, or null when it changes nothing"),
        check: text(400),
      }),
    )
    .min(1)
    .max(30),
  risks: z
    .array(
      z.strictObject({
        risk: text(400),
        way_back: text(400).nullable().describe("How to undo it, or null when there is no way back"),
      }),
    )
    .max(20),
  questions: z.array(z.strictObject({ question: text(400), recommendation: text(400) })).max(20),
});

export const planContent = planSpec.omit({ identity: true });

export type PlanSpec = z.infer<typeof planSpec>;
export type PlanContent = z.infer<typeof planContent>;
export type Diagram = PlanSpec["diagram"];
export type DependencyGraph = Extract<Diagram, { layout: "dependency-graph" }>;
export type Timeline = Extract<Diagram, { layout: "timeline" }>;
export type Architecture = Extract<Diagram, { layout: "architecture" }>;

export const planJsonSchema = () => z.toJSONSchema(planContent, { io: "input" }) as Record<string, unknown>;
