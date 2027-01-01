import "server-only";
import { e2e } from "@/lib/access";
import { databaseError } from "@/lib/passing";
import { adminClient } from "@/lib/supabase/admin";
import type { RunningThread } from "@/lib/threads/queue";

type Found = { run: { inputs: { plan?: { thread_id?: string } }; project: { repository: string | null } } };

// Whether a thread is the last step of the flow of an approved plan for anvil itself, and its run still waits for it. It
// uses anvil as a person does, so it gets a session of the test people.
export async function checksAnvil({ id, ownerId, recipeRunId }: Pick<RunningThread, "id" | "ownerId" | "recipeRunId">) {
  if (!recipeRunId) return false;
  const admin = adminClient();
  const { data: step, error } = await admin
    .from("recipe_records")
    .select("run:recipe_runs!inner(inputs, project:projects(repository))")
    .match({ run_id: recipeRunId, job: "verify", name: "verify", thread_id: id, state: "pending" })
    .maybeSingle<Found>();
  if (error) throw databaseError("Loading the step of the thread", error);
  const planned = step?.run.inputs.plan?.thread_id;
  if (!planned || step.run.project.repository?.toLowerCase() !== e2e.repository.toLowerCase()) return false;
  const { data: plan, error: failed } = await admin
    .from("threads")
    .select("id")
    .match({ id: planned, owner_id: ownerId })
    .not("approved_plan_version", "is", null)
    .maybeSingle();
  if (failed) throw databaseError("Loading the plan of the step", failed);
  return plan !== null;
}
