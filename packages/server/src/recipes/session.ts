import "server-only";
import type { Definition, Outputs } from "@anvil/recipes";
import { e2e, TEST_SESSION } from "../test-people";
import { ORIGIN } from "../mcp/links";
import { databaseError } from "../passing";
import { adminClient } from "../supabase/admin";
import type { RunningThread } from "../threads/queue";
import { call } from "./runs";

export const isAnvil = (repository: string | null) => repository?.toLowerCase() === e2e.repository.toLowerCase();

// How a thread of a job with a session uses it.
export const SIGNS_IN = [
  `The variable ${TEST_SESSION} opens signed-in sessions of the test account of anvil while you work. Do every check that needs somebody signed in with it, and do not look for an AWS profile or the e2e token. It is hidden like a secret: never print it or the cookies, and never pass it as an argument of a command.`,
  `In the code of browse, sign in first: await context.request.post("${ORIGIN}/api/e2e/session", { headers: { Authorization: "Bearer " + process.env.${TEST_SESSION} } }); then page.goto opens any page signed in. Each call of browse is a new browser, so each one signs in.`,
  `With curl: umask 077; printf 'header = "Authorization: Bearer %s"\\n' "$${TEST_SESSION}" | curl --config - -sS -o /dev/null -w '%{http_code}\\n' -c "$TMPDIR/session.cookies" -X POST ${ORIGIN}/api/e2e/session. It prints 200, and curl -b "$TMPDIR/session.cookies" is then signed in. Delete that file at the end.`,
  "That address with ?person=2 signs in the second test account, which has to see nothing of the first. Data that a check needs and that is not there can be made in these accounts. Delete the secrets and stop the threads and flows that you make in them.",
].join("\n");

// The jobs of a flow made from a plan that read what anvil stored: the last check, and the one that tries before the work
// what that check needs.
const READERS = ["ready", "verify"];
export const readsAnvil = (job: string, inputs: Outputs) => Boolean(inputs.plan) && READERS.includes(job);

// How they do it.
export const READS_ANVIL = [
  "The same variable reads the MCP of anvil, as the owner of this flow and only in its project, with the tools list_recipes, status and flow_history. Use it for a check that needs recipes, flows or how long they took. It works while your turn runs. Never print it.",
  `With curl: printf 'header = "Authorization: Bearer %s"\\n' "$${TEST_SESSION}" | curl --config - -sS ${ORIGIN}/api/mcp -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_recipes","arguments":{}}}'`,
].join("\n");

// The run that the thread does such a job of, if it is one of a plan.
export async function verifiedRun(threadId: string) {
  const { data, error } = await adminClient()
    .from("recipe_records")
    .select("job, run:recipe_runs!inner(owner_id, project_id, inputs)")
    .match({ thread_id: threadId, state: "pending" })
    .maybeSingle<{ job: string; run: { owner_id: string; project_id: string; inputs: Outputs } }>();
  if (error) throw databaseError("Loading the step of the thread", error);
  return data && readsAnvil(data.job, data.run.inputs) ? data.run : null;
}

// Whether a step is of a job that declares a session. The last check of a plan had one before a job could declare it, and
// runs of those versions are still open.
export const declaresSession = ({ job, name }: { job: string; name: string }, jobs: Definition["jobs"], inputs: Outputs) =>
  jobs[job]?.session === "test" || Boolean(inputs.plan && job === "verify" && name === "verify");

type Found = { job: string; name: string; run: { recipe_id: string | null; version: number; inputs: Outputs; project: { repository: string | null } } };

// Whether a thread is a step that its run still waits for, of a job that declares a session, in the repository of anvil
// itself. The session can do there what the test people can, so the run needs write access too.
export async function getsSession({ id, recipeRunId }: Pick<RunningThread, "id" | "recipeRunId">) {
  if (!recipeRunId) return false;
  const admin = adminClient();
  const { data: step, error } = await admin
    .from("recipe_records")
    .select("job, name, run:recipe_runs!inner(recipe_id, version, inputs, project:projects(repository))")
    .match({ run_id: recipeRunId, thread_id: id, state: "pending" })
    .maybeSingle<Found>();
  if (error) throw databaseError("Loading the step of the thread", error);
  if (!step?.run.recipe_id || !isAnvil(step.run.project.repository)) return false;
  const { data: version, error: failed } = await admin
    .from("recipe_versions")
    .select("jobs:definition->jobs")
    .match({ recipe_id: step.run.recipe_id, version: step.run.version })
    .maybeSingle<{ jobs: Definition["jobs"] }>();
  if (failed) throw databaseError("Loading the recipe of the step", failed);
  return version !== null && declaresSession(step, version.jobs, step.run.inputs) && (await call<boolean>("recipe_may_write", { p_run_id: recipeRunId }));
}
