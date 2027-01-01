import { awsAccess, invoker } from "@anvil/server/router/aws";
import { adminClient } from "@anvil/server/supabase/admin";

// AWS calls this each minute. The database settles threads, and says whether there is anything to do. Then the machines function looks at what
// there is, and nobody waits for it.
export async function onMinute() {
  const { data, error } = await adminClient().rpc("is_anything_due");
  if (error) throw new Error(`The database did not say what is due: ${error.code}`);
  if (data) await invoker(awsAccess(), process.env.ANVIL_AWS_MACHINES_NAME ?? "").send({ action: "clean" });
  return { ok: true, due: data === true };
}
