// One real thread of the e2e user that reads GitHub through the proxy, with the notice of its end at two endpoints. See
// .github/workflows/cutover.yml, with which it goes away.
import { call, E2E, E2E_ID, expect, FINAL, issue, LOOK_MS, pause, REPOSITORY, revoke, show, sql, viaMcp } from "./production.mjs";

const [artifact, size] = process.argv.slice(2);
const ENDPOINTS = ["cutover-1", "cutover-2"];
const from = Date.now();
const at = () => `${Math.round((Date.now() - from) / 1000)} s`;

issue();
try {
  // The sign-in page answers any POST with 200.
  for (const name of ENDPOINTS) await call("register_webhook", { name, url: `https://anvil.bixku.dev/sign-in?check=${name}` });
  const { thread_id: id } = await call("create_thread", {
    project: REPOSITORY,
    title: "Check of the GitHub proxy on AWS",
    model: "sonnet",
    effort: "low",
    access: "read",
    follow: true,
    prompt: `Only read. Change and install nothing. Run these commands, each once, and answer with exactly what they print, and with the whole error of one that fails:
1. git fetch origin main && git rev-parse origin/main
2. git remote -v
3. gh api "repos/${REPOSITORY}/contents/apps%2Fbackend?ref=main" --jq length
4. gh api "repos/${REPOSITORY}/actions/runs?per_page=1" --jq '.workflow_runs[0].name'
5. gh api repos/${REPOSITORY}/actions/artifacts/${artifact}/zip | wc -c
6. T=$(mktemp -d) && git clone --quiet http://127.0.0.1:9418/${REPOSITORY}.git "$T/c" && git -C "$T/c" rev-parse HEAD && rm -rf "$T"`,
  });
  console.log(`thread ${id} created at ${at()}`);
  let state = "";
  while (!FINAL.includes(state)) {
    expect(Date.now() - from < 15 * 60_000, "the thread did not end within 15 minutes");
    await pause(LOOK_MS);
    const now = sql("select state from public.threads where id = :'id';", { id });
    if (now !== state) console.log(`${at()}: ${now}`);
    state = now;
  }
  const { response } = await viaMcp(id);
  show("What the thread said", response);
  const events = () => sql(
    `select e.name, o.type, o.delivery, o.attempts, o.last_status from public.webhook_outbox o join public.webhook_endpoints e on e.id = o.endpoint_id
     where o.thread_id = :'id' order by 1, 2;`, { id });
  for (let tries = 0; tries < 9 && events().split("\n").filter((line) => line.includes("|delivered|")).length < 2; tries += 1) await pause(LOOK_MS);
  show("Notices", events());
  await call("settle", { thread_id: id });
  console.log(`settled: ${sql("select settled_at is not null from public.threads where id = :'id';", { id })}`);
  expect(state === "done", `the thread is ${state}`);
  expect(response.includes(size), "the large answer did not arrive whole");
  expect(events().split("\n").filter((line) => line.includes("|delivered|")).length >= 2, "a notice was not delivered");
} finally {
  for (const name of ENDPOINTS) await call("remove_webhook", { webhook: name }).catch((error) => console.error(error.message));
  revoke();
  console.log(`tokens left: ${sql(`select count(*) from public.client_tokens where revoked_at is null and client_id in (select id from public.clients where name = 'release-check' and owner_id = ${E2E_ID});`, { e2e: E2E })}`);
}
