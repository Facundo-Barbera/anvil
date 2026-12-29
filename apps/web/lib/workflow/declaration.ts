import { parse } from "yaml";
import { z } from "zod";
import type { RunsOn } from "@anvil/protocol";
import type { Setup, Step } from "@anvil/protocol";

export const WORKFLOW_FILE = ".anvil/workflow.yml";

export type Workflow = {
  runsOn: RunsOn;
  setup: Setup[];
  desktop: boolean;
  steps: Step[];
  artifacts: string[];
};

export class WorkflowError extends Error {}

const text = z.string().trim().max(10_000);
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
  .max(255)
  .refine((path) => /^[^/~\\\0]/.test(path) && !path.split("/").includes(".."), {
    error: "artifacts must be paths inside the repository",
  });

const declaration = z
  .strictObject({
    "runs-on": z.enum(["ec2-small", "ec2-large"]).default("ec2-small"),
    setup: z.array(z.enum(["docker"])).default([]),
    desktop: z.boolean().default(false),
    steps: z
      .array(step)
      .max(50)
      .refine((steps) => steps.some((item) => "agent" in item), { error: "steps need at least one agent step" })
      .refine((steps) => !("approval" in (steps.at(-1) ?? {})), { error: "an approval cannot be the last step" })
      .default([{ agent: "" }]),
    artifacts: z.array(artifactPath).max(50).default([]),
  })
  .transform(({ "runs-on": runsOn, ...rest }): Workflow => ({ runsOn, ...rest }));

export const DEFAULT_WORKFLOW = declaration.parse({});

export function readWorkflow(source: string): Workflow {
  let value: unknown;
  try {
    value = parse(source, { maxAliasCount: 0 });
  } catch (error) {
    throw new WorkflowError(`${WORKFLOW_FILE} is not valid YAML: ${error instanceof Error ? error.message : ""}`);
  }
  const result = declaration.safeParse(value ?? {});
  if (!result.success) throw new WorkflowError(`${WORKFLOW_FILE} is not valid: ${z.prettifyError(result.error)}`);
  return result.data;
}
