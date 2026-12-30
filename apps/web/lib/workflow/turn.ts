import type { StoredPlan } from "@/lib/plans/store";
import { pendingEntries, PLANNING, turnPrompt, type Entry } from "@/lib/threads/prompt";
import type { GrantedStep } from "@anvil/protocol";
import type { Workflow } from "./declaration";

type TurnInput = {
  prompt: string;
  history: Entry[];
  plan: Pick<StoredPlan, "version" | "sha256" | "spec"> | null;
  workflow: Workflow;
  currentStep: number;
  needsApproval: boolean;
};

const joined = (...parts: string[]) => parts.filter(Boolean).join("\n\n");

export function turnSteps({ prompt, history, plan, workflow, currentStep, needsApproval }: TurnInput): GrantedStep[] {
  const { steps } = workflow;
  const entries = pendingEntries(history);
  const asked = (...actions: string[]) => entries.some(({ action }) => actions.includes(action));
  const approvalAt = (index: number) => {
    const step = steps[index];
    return step && "approval" in step ? step.approval : null;
  };

  // A message that a proposal left behind asks for another proposal, not for the first step again.
  let first = asked("create", "reply") && !asked("propose") ? 0 : currentStep;
  if (asked("approve") && approvalAt(first) !== null) first += 1;

  const instructions = turnPrompt(prompt, entries, plan);
  if (needsApproval) {
    return [{ index: first, approval: joined(instructions, approvalAt(first) ?? "", PLANNING) }];
  }

  const next = steps.findIndex((step, index) => index >= first && "approval" in step);
  let told = false;
  return steps.slice(first, next === -1 ? undefined : next + 1).map((step, offset) => {
    const index = first + offset;
    if ("run" in step) return { index, ...step };
    const before = told ? "" : instructions;
    told = true;
    return "approval" in step
      ? { index, approval: joined(before, step.approval, PLANNING) }
      : { index, agent: joined(before, step.agent) };
  });
}
