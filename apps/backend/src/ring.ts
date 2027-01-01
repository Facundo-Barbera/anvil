import { answer, bearer } from "@anvil/server/http";
import { awsAccess, invoker } from "@anvil/server/router/aws";
import { adminClient } from "@anvil/server/supabase/admin";

// The database calls this in the minutes in which something is due, see wake_if_due, and never otherwise. The machines
// function looks at what there is, and nobody waits for it.
export async function onRing(request: Request) {
  const { data, error } = await adminClient().rpc("is_waking_key", { p_key: bearer(request.headers) });
  if (error) throw new Error(`The key of the database could not be checked: ${error.code}`);
  if (data !== true) return answer({ code: "unauthorized" }, 401);
  await invoker(awsAccess(), process.env.ANVIL_AWS_MACHINES_NAME ?? "").send({ action: "clean" });
  return answer({ ok: true });
}
