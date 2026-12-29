import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import { ThreadError } from "@/lib/threads/core";
import type { Thread } from "@/lib/threads/types";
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
      const { data, error } = await adminClient()
        .from("threads")
        .select("id, latest_plan_version")
        .eq("id", threadId)
        .maybeSingle<Pick<Thread, "id" | "latest_plan_version">>();
      if (error) throw new Error(`Loading the thread failed: ${error.code}`);
      if (!data) return [];

      try {
        const result = await submitPlan(data, content, { kind: "system", stateVersion });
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
