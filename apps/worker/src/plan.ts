import type { WorkerTool } from "../contracts/pr12.js";
import type { PlanCheck } from "@anvil/protocol";

type PlanToolOptions = {
  schema: Record<string, unknown>;
  redact(text: string): string;
  check(plan: Record<string, unknown>): Promise<PlanCheck>;
  accept(plan: Record<string, unknown>): void;
};

const answer = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], isError });

export function planTool({ schema, redact, check, accept }: PlanToolOptions): WorkerTool {
  return {
    name: "submit_plan",
    description:
      "Hand in your proposal for approval. anvil checks it and draws it. If it is refused, correct the errors and call this again. A later call replaces an earlier one.",
    inputSchema: schema,
    async run(input) {
      const plan = JSON.parse(redact(JSON.stringify(input))) as Record<string, unknown>;
      let checked: PlanCheck;
      try {
        checked = await check(plan);
      } catch {
        return answer("anvil could not check the proposal. Call submit_plan again.", true);
      }
      if (checked.errors.length) {
        const errors = checked.errors.map(({ path, message }) => (path ? `${path}: ${message}` : message));
        return answer(`The proposal was refused:\n${errors.join("\n")}`, true);
      }
      accept(plan);
      return answer("The proposal is accepted for review. End your turn now with one short sentence.");
    },
  };
}
