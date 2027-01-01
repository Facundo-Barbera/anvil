// One real thread of the e2e user that reads GitHub through the proxy. It goes straight to the address in SITE.
import { call, expect, FINAL, issue, LOOK_MS, pause, publish, REPOSITORY, revoke, stateOf, viaMcp } from "./production.mjs";

const BOT = "release-check";
const from = Date.now();
const at = () => `${Math.round((Date.now() - from) / 1000)} s`;

issue(BOT);
let id;
try {
  ({ thread_id: id } = await call("create_thread", {
    project: REPOSITORY,
    title: "Check of the backend",
    model: "sonnet",
    effort: "low",
    access: "read",
    prompt: `Only read. Change and install nothing. Run these commands, each once, and answer with exactly what they print:
1. git fetch origin main && git rev-parse origin/main
2. gh api "repos/${REPOSITORY}/contents/apps%2Fbackend?ref=main" --jq length
3. gh api "repos/${REPOSITORY}/actions/runs?per_page=1" --jq '.workflow_runs[0].name'`,
  }));
  const seen = [`created after ${at()}`];
  let state = "";
  while (!FINAL.includes(state)) {
    expect(Date.now() - from < 15 * 60_000, "the thread did not end within 15 minutes");
    await pause(LOOK_MS);
    const now = stateOf(id);
    if (now !== state) seen.push(`${now} after ${at()}`);
    state = now;
  }
  const { response } = await viaMcp(id);
  publish("One real thread", [id, ...seen, response].join("\n"));
  expect(state === "done" && /[0-9a-f]{40}/.test(response), `the thread is ${state}`);
} finally {
  if (id) {
    if (!FINAL.includes(stateOf(id))) await call("cancel", { thread_id: id, reason: "The check ended" });
    await call("settle", { thread_id: id });
  }
  revoke(BOT);
}
