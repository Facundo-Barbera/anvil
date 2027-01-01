// One real thread of the e2e user that reads GitHub through the proxy, and the notices that anvil sent since then. See
// .github/workflows/vercel-cpu.yml, with which it goes away.
import { call, E2E, E2E_ID, expect, FINAL, issue, LOOK_MS, pause, REPOSITORY, revoke, show, sql, viaMcp } from "./production.mjs";

const [artifact, size] = process.argv.slice(2);
const from = Date.now();
const at = () => `${Math.round((Date.now() - from) / 1000)} s`;

issue();
try {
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
  // Only the hosts in ANVIL_WEBHOOK_HOSTS can have an endpoint, so these are the ones that bots really use.
  await pause(LOOK_MS);
  const about = `select row_number() over (order by e.id) as endpoint, split_part(e.url, '/', 3) as host, e.id from public.webhook_endpoints e`;
  show("Notices of this thread", sql(`select e.endpoint, o.type, o.delivery, o.last_status from public.webhook_outbox o join (${about}) e on e.id = o.endpoint_id where o.thread_id = :'id';`, { id }));
  show("Every notice since the cutover", sql(
    `select 'endpoint ' || e.endpoint, e.host, o.type, o.delivery, o.last_status, count(*), max(o.attempts) as most_tries, max(o.occurred_at), max(o.settled_at - o.occurred_at) as slowest
     from public.webhook_outbox o join (${about}) e on e.id = o.endpoint_id where o.occurred_at > '2027-01-01T15:14:24Z' group by 1, 2, 3, 4, 5 order by 1, 3;`));
  await call("settle", { thread_id: id });
  console.log(`settled: ${sql("select settled_at is not null from public.threads where id = :'id';", { id })}`);
  expect(state === "done", `the thread is ${state}`);
  expect(response.includes(size), "the large answer did not arrive whole");
} finally {
  revoke();
  console.log(`tokens left: ${sql(`select count(*) from public.client_tokens where revoked_at is null and client_id in (select id from public.clients where name = 'release-check' and owner_id = ${E2E_ID});`, { e2e: E2E })}`);
}
