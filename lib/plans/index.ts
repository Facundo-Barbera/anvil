import { createHash } from "node:crypto";
import { checkHtml, checkSpec, type PlanError } from "./checks";
import { renderPlan } from "./render";
import { planSpec } from "./spec";

export { planJsonSchema } from "./spec";
export type { PlanSpec } from "./spec";
export type { PlanError } from "./checks";

export type PlanResult = { ok: true; html: string; sha256: string } | { ok: false; errors: PlanError[] };

export const buildPlan = (input: unknown): PlanResult => {
  const parsed = planSpec.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })) };
  }
  const specErrors = checkSpec(parsed.data);
  if (specErrors.length) return { ok: false, errors: specErrors };
  const html = renderPlan(parsed.data);
  const htmlErrors = checkHtml(html);
  if (htmlErrors.length) return { ok: false, errors: htmlErrors };
  return { ok: true, html, sha256: createHash("sha256").update(html).digest("hex") };
};
