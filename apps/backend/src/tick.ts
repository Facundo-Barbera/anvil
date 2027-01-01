import type { Tick } from "@anvil/protocol";
import { checkAccess } from "@anvil/server/github/access-checks";
import { emailNotices } from "@anvil/server/machines/notice-email";
import { connection } from "@anvil/server/router/server";
import { lookForLandings } from "@anvil/server/threads/settling";

// What the machines function says and asks. After a report it also wakes the flows, in a call of its own.
export async function onTick(tick: Tick): Promise<unknown> {
  const connected = connection();
  if (!connected) throw new Error("The backend is not connected");
  if (tick.kind !== "report") return connected.cleanup(tick);

  const results = await Promise.allSettled([
    connected.cleanup(tick),
    emailNotices(),
    lookForLandings(connected.repositories),
    checkAccess(connected.repositories),
  ]);
  const failures = results.flatMap((result) => (result.status === "rejected" ? [String(result.reason)] : []));
  if (failures.length) throw new Error(`The tick failed: ${failures.join("; ")}`);
  return { ok: true };
}
