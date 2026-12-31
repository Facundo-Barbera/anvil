import { z } from "zod";
import type { RunsOn } from "@anvil/protocol";
import type { Setup, Step } from "@anvil/protocol";
import { insideRepository, readDeclaration } from "./read";

export const WORKFLOW_FILE = ".anvil/workflow.yml";

export type Workflow = {
  runsOn: RunsOn;
  setup: Setup[];
  desktop: boolean;
  steps: Step[];
  artifacts: string[];
};

const text = z.string().trim();
const words = text.nullable().transform((value) => value ?? "");

const step = z.union(
  [
    z.strictObject({ run: text.min(1), background: z.boolean().optional() }),
    z.strictObject({ agent: words }),
    z.strictObject({ approval: words }),
  ],
  { error: "each step needs exactly one of run, agent or approval" },
);

const artifactPath = z
  .string()
  .refine(insideRepository, {
    error: "artifacts must be paths inside the repository",
  });

const declaration = z
  .strictObject({
    "runs-on": z.enum(["ec2-small", "ec2-large"]).default("ec2-small"),
    setup: z.array(z.enum(["docker"])).default([]),
    desktop: z.boolean().default(false),
    steps: z
      .array(step)
      .refine((steps) => steps.some((item) => "agent" in item), { error: "steps need at least one agent step" })
      .refine((steps) => !("approval" in (steps.at(-1) ?? {})), { error: "an approval cannot be the last step" })
      .default([{ agent: "" }]),
    artifacts: z.array(artifactPath).default([]),
  })
  .transform(({ "runs-on": runsOn, ...rest }): Workflow => ({ runsOn, ...rest }));

export const DEFAULT_WORKFLOW = declaration.parse({});

export const readWorkflow = (source: string): Workflow => readDeclaration(WORKFLOW_FILE, declaration, source);
