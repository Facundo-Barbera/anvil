import { call } from "@anvil/server/database/client";
import { awsAccess, invoker } from "@anvil/server/router/aws";

// AWS calls this each minute. The database settles threads, and says whether there is anything to do. Then the machines function looks at what
// there is, and nobody waits for it.
export async function onMinute() {
  const due = await call<boolean>("is_anything_due", {});
  if (due) await invoker(awsAccess(), process.env.ANVIL_AWS_MACHINES_NAME ?? "").send({ action: "clean" });
  return { ok: true, due };
}
