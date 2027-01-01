import "server-only";
import type { Definition } from "@anvil/recipes";
import { call, RecipeError, recordsOf, stepId, type RecipeRecord, type RecipeRun } from "./runs";
import { failedStepOf } from "./steps";
import { versionOf } from "./stored";

// The records of a step and of everything that came after it: in its job, in the jobs that need that one, and in the
// later rounds of a loop. What ran next to it stays.
function recordsFrom(step: string, records: RecipeRecord[], jobs: Definition["jobs"]) {
  const own = records.find((record) => stepId(record) === step);
  const ended = own?.settled_at ? Date.parse(own.settled_at) : Infinity;
  const after = new Set([step.split("/")[0]!]);
  // A set also goes through what is added to it meanwhile.
  for (const job of after) {
    for (const [name, { needs }] of Object.entries(jobs)) if (needs?.includes(job)) after.add(name);
    const goto = jobs[job]?.on_fail?.goto;
    if (goto) after.add(goto);
  }
  return records.filter(
    (record) =>
      record === own ||
      // The threads that solve the conflicts of a landing are part of its step. See land.ts of packages/recipes.
      stepId(record).startsWith(`${step}-resolve-`) ||
      (after.has(record.job) && Date.parse(record.created_at) >= ended),
  );
}

// Starts a step of a run that failed again, by default the one where it failed, and the run goes on from there. Whoever
// calls it has looked up the run as theirs.
export async function relaunchStep(run: RecipeRun, { step: wanted, follow }: { step?: string; follow: boolean }) {
  if (run.state !== "failed") throw new RecipeError("invalid_state", `Only a run that failed can relaunch a step, and this one is ${run.state}.`);
  if (!run.recipe_id) throw new RecipeError("invalid_state", "This run has no stored version of its recipe, so it cannot go on.");
  const [records, { definition }] = await Promise.all([recordsOf([run.id]), versionOf(run.recipe_id, run.version)]);
  // A failure can quote the threads of other steps, so what was stored about it comes first.
  const failed = run.failed_step ?? failedStepOf(run, records);
  const step = wanted ?? failed;
  if (!step) throw new RecipeError("invalid_input", "This run does not say at which step it failed. Give step, one of the names in records of status.");
  if (step !== failed && !records.some((record) => stepId(record) === step)) throw new RecipeError("not_found", `This run has no step named ${step}. records in status has their names.`);
  // The step that failed would end the run again, also when it is not after the wanted one.
  const again = new Set([step, failed ?? step].flatMap((from) => recordsFrom(from, records, definition.jobs)).map(stepId));
  await call("relaunch_recipe_steps", { p_run_id: run.id, p_steps: [...again], p_follow: follow });
}
