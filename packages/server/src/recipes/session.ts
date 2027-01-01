import "server-only";
import { e2e, TEST_BOT_TOKEN, TEST_SESSION } from "../test-people";
import { ORIGIN } from "../mcp/links";
import { hasWriteGrant } from "../github/write-grants";
import { databaseError } from "../passing";
import { adminClient } from "../supabase/admin";
import type { RunningThread } from "../threads/queue";
import type { ThreadAccess } from "../threads/types";
import { call } from "./runs";

const isAnvil = (repository: string | null) => repository?.toLowerCase() === e2e.repository.toLowerCase();

// How a thread with a session uses it.
const SIGNS_IN = [
  `The variable ${TEST_SESSION} opens signed-in sessions of the test account of anvil while you work. Do every check that needs somebody signed in with it, and do not look for an AWS profile or the e2e token. It is hidden like a secret: never print it or the cookies, and never pass it as an argument of a command.`,
  `In the code of browse, sign in first: await context.request.post("${ORIGIN}/api/e2e/session", { headers: { Authorization: "Bearer " + process.env.${TEST_SESSION} } }); then page.goto opens any page signed in. Each call of browse is a new browser, so each one signs in.`,
  `With curl: umask 077; printf 'header = "Authorization: Bearer %s"\\n' "$${TEST_SESSION}" | curl --config - -sS -o /dev/null -w '%{http_code}\\n' -c "$TMPDIR/session.cookies" -X POST ${ORIGIN}/api/e2e/session. It prints 200, and curl -b "$TMPDIR/session.cookies" is then signed in. Delete that file at the end.`,
  "That address with ?person=2 signs in the second test account, which has to see nothing of the first. Data that a check needs and that is not there can be made in these accounts. Delete the secrets and stop the threads and flows that you make in them.",
].join("\n");

// How it reads what anvil stored.
const READS_ANVIL = [
  `The variable ${TEST_BOT_TOKEN} reads the MCP of anvil as the test account, with the tools status and list_recipes. Use it for the threads and flows of the test account, also those that you start on its pages. ${TEST_SESSION} is a bearer there too, and reads as the owner of this thread and only in its project, with status, list_recipes and flow_history. Both work while your turn runs. Never print them, and do not look for another bot token.`,
  `With curl: printf 'header = "Authorization: Bearer %s"\\n' "$${TEST_BOT_TOKEN}" | curl --config - -sS ${ORIGIN}/api/mcp -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"status","arguments":{}}}'`,
].join("\n");

// What the agent is told next to the session, about its machine.
export const USES_SESSION = `${SIGNS_IN}\n\n${READS_ANVIL}`;

type Found = { access: ThreadAccess; client_id: string | null; project_id: string; run_id: string | null; project: { repository: string | null } };

// Whether a thread or a machine works with write access in the repository of anvil itself, because the session can do there
// what the test people can. A step that its run still waits for has the right of the run, and every other one its own.
export async function getsSession({ id }: Pick<RunningThread, "id">) {
  const admin = adminClient();
  const { data: thread, error } = await admin
    .from("threads")
    .select("access, client_id, project_id, run_id:recipe_run_id, project:projects!inner(repository)")
    .eq("id", id)
    .maybeSingle<Found>();
  if (error) throw databaseError("Loading the project of the thread", error);
  if (!thread || !isAnvil(thread.project.repository)) return false;
  if (thread.run_id) {
    const { data: step, error: failed } = await admin
      .from("recipe_records")
      .select("run_id")
      .match({ run_id: thread.run_id, thread_id: id, state: "pending" })
      .maybeSingle();
    if (failed) throw databaseError("Loading the step of the thread", failed);
    if (step) return call<boolean>("recipe_may_write", { p_run_id: thread.run_id });
  }
  return thread.access === "write" && (thread.client_id === null || (await hasWriteGrant(thread.project_id, thread.client_id)));
}
