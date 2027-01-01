import "server-only";
import { row } from "../database/client";
import { sql } from "../database/sql";
import { ThreadError } from "../threads/core";
import type { Thread } from "../threads/types";
import { planJsonSchema, type PlanError } from "./index";
import { checkPlan, submitPlan } from "./store";

export function turnPlans(changed: () => void) {
  return {
    schema: planJsonSchema,

    check: checkPlan,

    async submit(
      threadId: string,
      stateVersion: number,
      content: Record<string, unknown>,
    ): Promise<PlanError[]> {
      const thread = await row<Pick<Thread, "id" | "latest_plan_version">>("Loading the thread", sql`select id, latest_plan_version from threads where id = ${threadId}`);
      if (!thread) return [];

      try {
        const result = await submitPlan(thread, content, { kind: "system", stateVersion });
        if (!result.ok) return result.errors;
      } catch (failure) {
        if (!(failure instanceof ThreadError)) throw failure;
        if (failure.code === "version_conflict") return [];
        if (failure.code === "invalid_input") {
          return [{ path: "", message: "anvil could not store the proposal" }];
        }
        throw failure;
      }
      changed();
      return [];
    },
  };
}

export type TurnPlans = ReturnType<typeof turnPlans>;
