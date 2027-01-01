// Cancels the ten threads that a browser check left in the queue on 2027-01-01 at 02:49, as the e2e user does on the page
// of each. The database is only read. See .github/workflows/vercel-cpu.yml, with which it goes away.
import { E2E, E2E_ID, e2eToken, expect, ORIGIN, pause, signInAs, sql } from "./production.mjs";

const states = (ids) => sql(`select id, state, state_version, created_at from public.threads where id = any (string_to_array(:'ids', ',')) order by created_at;`, { ids: ids.join(",") });
const queued = () => sql(`select count(*) from public.threads where state = 'queued' and owner_id = ${E2E_ID};`, { e2e: E2E });
const ids = sql(
  `select id from public.threads where owner_id = ${E2E_ID} and state = 'queued' and is_test and rehearsed_aws_error = 'InsufficientInstanceCapacity'
     and prompt ~ '^Browser check \\d+ without a machine: ' and created_at >= '2027-01-01T02:45:00Z' and created_at < '2027-01-01T02:55:00Z' order by created_at;`,
  { e2e: E2E },
).split("\n").filter(Boolean);
console.log(`Queued threads of the e2e user: ${queued()}. Before:\n${ids.length ? states(ids) : "none"}`);
expect(ids.length === 10, `${ids.length} threads match instead of 10, so none was canceled`);

const cookie = (await signInAs(1, e2eToken())).join("; ");
const ask = (path, init) => fetch(`${ORIGIN}${path}`, { redirect: "manual", ...init, headers: { cookie, origin: ORIGIN, "content-type": "application/json" } });
for (const id of ids) {
  const { status } = await ask(`/api/threads/${id}`, { method: "POST", body: JSON.stringify({ action: "cancel", reason: "Left in the queue by a browser check of 2027-01-01" }) });
  console.log(`cancel ${id}: ${status}`);
}
await ask("/api/session", { method: "DELETE" });
await pause(2000);
console.log(`After:\n${states(ids)}\nQueued threads of the e2e user: ${queued()}`);
expect(states(ids).split("\n").every((line) => line.includes("|canceled|")), "not all of them are canceled");
