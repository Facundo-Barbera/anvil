import { createHash } from "node:crypto";
import { checkHtml, checkSpec, type PlanError } from "./checks";
import { listSections, summarize, type PlanSection } from "./outline";
import { renderPlan } from "./render";
import { planSpec, type PlanSpec } from "./spec";

export { planChanges, planContent, planDraft, planJsonSchema } from "./spec";
export type { PlanChanges, PlanContent, PlanDraft, PlanSpec } from "./spec";
export type { PlanSection } from "./outline";
export type { PlanError } from "./checks";

export type PlanResult = { ok: true; spec: PlanSpec; html: string; sha256: string; summary: string; sections: PlanSection[] } | { ok: false; errors: PlanError[] };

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
  return {
    ok: true,
    spec: parsed.data,
    html,
    sha256: createHash("sha256").update(html).digest("hex"),
    summary: summarize(parsed.data),
    sections: listSections(parsed.data),
  };
};
