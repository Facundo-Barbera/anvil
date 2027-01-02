// Runs the first stored recipes once for real, as the bot that starts it and answers its waits. A version of a recipe that passed is
// not run again, so this costs nothing until a recipe changes. Everything happens on a scratch branch, never on main.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { BOT, call, E2E, E2E_ID, expect, FINAL, LOOK_MS, ORIGIN, pause, publish, REPOSITORY, sql, stateOf, viaMcp } from "./production.mjs";

const PATIENCE_MS = 40 * 60_000;
// Verify uploads this folder.
export const PICTURES = "recipe-evidence";
const SCRATCH = `anvil-check/${Date.now()}`;

// The version that the project of the e2e user uses of each recipe. One that was deleted there is not here, nor checked.
let versions = {};
const passedKey = (recipe) => `passed:${recipe}:stored-v${versions[recipe]}`;
const hasPassed = (recipe) =>
  sql(
    `select 1 from public.recipe_runs r join public.clients c on c.id = r.client_id
     where c.name = :'bot' and c.owner_id = ${E2E_ID} and r.idempotency_key = :'key' limit 1;`,
    { bot: BOT, e2e: E2E, key: passedKey(recipe) },
  ) === "1";

const branches = new Set([SCRATCH]);
const runs = [];

// The e2e user cannot turn on write access, which needs a passkey, so the check writes it and ends it in the database.
const writeAccess = (text) => sql(text, { e2e: E2E, bot: BOT, repository: REPOSITORY });
const grant = () =>
  writeAccess(`insert into public.repository_write_grants (owner_id, project_id, client_id, granted_by, expires_at)
  select c.owner_id, p.id, c.id, :'bot', now() + interval '2 hours'
  from public.clients c join public.projects p on p.owner_id = c.owner_id and p.repository = :'repository'
  where c.owner_id = ${E2E_ID} and c.name = :'bot' and public.active_write_grant(p.id, c.id) is null
  order by p.created_at limit 1;`);
const ungrant = () =>
  writeAccess(`update public.repository_write_grants set revoked_at = clock_timestamp(), revoked_by = :'bot'
  where revoked_at is null and client_id in (select id from public.clients where owner_id = ${E2E_ID} and name = :'bot');`);

async function thread(title, prompt, branch) {
  const { thread_id: id } = await call("create_thread", { project: "anvil", title, prompt, model: "sonnet", access: "write", delivery: branch ? { branch } : {} });
  console.log(`${title}: ${id}`);
  for (const started = Date.now(); Date.now() - started < PATIENCE_MS; await pause(LOOK_MS)) {
    if (!FINAL.includes(stateOf(id))) continue;
    const { state, outputs, failure } = await viaMcp(id);
    expect(state === "done", `${id} ended as ${state}: ${failure}`);
    expect(outputs.delivery?.status === "published", `${id} pushed nothing: ${JSON.stringify(outputs.delivery)}`);
    branches.add(outputs.delivery.branch);
    return { id, ...outputs.delivery };
  }
  throw new Error(`${id} did not finish in time`);
}

const statusOf = async (id) => (await call("status", { recipe_run_id: id })).recipe_runs[0];

// The bot is refused first. Then the e2e user, who owns these runs, answers, with the function behind the page Flows.
async function answerAsOwner(reply) {
  const { recipe_run_id: id, wait, outputs } = reply;
  const refusal = await call("reply", reply).then(() => "no error", (error) => error.message);
  expect(refusal.includes(`Only the owner can answer ${wait}`), `${id}: a bot that answered for the owner got ${refusal}`);
  const [job, name] = wait.split("/");
  const result = JSON.stringify({ outputs, artifacts: [], answered_by: "owner" });
  const stored = sql("select public.answer_recipe_wait(:'id', :'job', :'name', :'result'::jsonb);", { id, job, name, result });
  expect(stored === "t", `${id}: the answer of the owner to ${wait} was not stored`);
}

const markOf = (id) => sql("select public.run_mark(r) from public.recipe_runs r where id = :'id';", { id });

// Follows a run to its end and answers what it asks. It is read again only when something about it changed.
async function follow(id, answer) {
  for (let last = "", seen = "", started = Date.now(); Date.now() - started < PATIENCE_MS; await pause(LOOK_MS)) {
    const mark = markOf(id);
    if (mark === seen) continue;
    seen = mark;
    const run = await statusOf(id);
    const now = `${run.state} ${run.records.filter(({ state }) => state === "pending").map(({ name }) => name).join(" ")}`;
    if (now !== last) console.log(`${run.recipe} ${id}: ${now}`);
    last = now;
    if (run.state === "done") return run;
    expect(!FINAL.includes(run.state), `${run.recipe} ${id} ended as ${run.state}: ${run.failure}`);
    for (const wait of run.waits) {
      const outputs = await answer(wait);
      console.log(`${id}: answered ${wait.wait} with ${JSON.stringify(outputs)}`);
      const reply = { recipe_run_id: id, wait: wait.wait, outputs, ...(wait.shown_sha256 ? { shown_sha256: wait.shown_sha256 } : {}) };
      await (wait.for === "owner" ? answerAsOwner(reply) : call("reply", reply));
    }
  }
  throw new Error(`${id} did not finish in time. It was at: ${(await statusOf(id)).records.filter(({ state }) => state === "pending").map(({ name }) => name)}`);
}

async function start(recipe, inputs, answer = /** @type {(wait: any) => object} */ ((wait) => { throw new Error(`Unexpected question: ${wait.ask}`); })) {
  const { recipe_run_id: id } = await call("start_recipe", { project: "anvil", recipe, inputs, model: "sonnet", follow: false });
  runs.push(id);
  return follow(id, answer);
}

const describe = (run) => [
  `${run.recipe} v${run.version}, ${run.recipe_run_id}: ${run.state}`,
  ...run.records.map(({ name, state, url, outputs, answered_by: by }) =>
    [`- ${name}: ${state}`, url, by && `answered by ${by}`, outputs && JSON.stringify(outputs).slice(0, 400)].filter(Boolean).join(" "),
  ),
  `Outputs: ${JSON.stringify(run.outputs).slice(0, 1500)}`,
];

const webhookOf = (id) =>
  sql(`select string_agg(concat_ws(' ', type, id, delivery, last_status), ', ') from public.webhook_outbox where recipe_run_id = :'id' and type like 'recipe.%';`, { id });

function passed(title, ...done) {
  const lines = done.flatMap((run) => [...describe(run), `Webhook: ${webhookOf(run.recipe_run_id) || "no endpoint"}`]);
  // A check can run a recipe whose version passed before, as blind-build does with land. The earlier run then keeps the mark.
  for (const run of done) {
    sql(
      `update public.recipe_runs r set idempotency_key = :'key' where r.id = :'id' and not exists (
         select 1 from public.recipe_runs earlier where earlier.owner_id is not distinct from r.owner_id
         and earlier.client_id is not distinct from r.client_id and earlier.idempotency_key = :'key');`,
      { key: passedKey(run.recipe), id: run.recipe_run_id },
    );
  }
  publish(title, lines.join("\n"));
}

async function onePr() {
  const run = await start(
    "one-pr",
    {
      request: "Create docs/glossary.md with one line for each of these words: thread, turn, machine, recipe. Take their meaning from README.md and docs/. Commit it.",
      base: SCRATCH,
    },
    ({ wait }) => (wait.endsWith("review-1") ? { choice: "change", note: "Also explain the word artifact, on one more line. Commit it." } : { choice: "merge" }),
  );
  expect(run.outputs.change.merged === true, `one-pr did not merge: ${JSON.stringify(run.outputs)}`);
  passed("Recipe one-pr: sent back once, then merged", run);
}

async function blindBuild() {
  await call("activate_recipe", { project: "anvil", recipe: "land" });
  const built = await start("blind-build", {
    spec: "In scripts/size.mjs, add a flag --json that prints the same sizes as one JSON array instead of the table. Without the flag nothing changes, and the exit code stays the same with it. Commit it.",
    target: SCRATCH,
  });
  let id = "";
  for (const started = Date.now(); !id; await pause(LOOK_MS)) {
    expect(Date.now() - started < 3 * 60_000, "land did not start by itself after blind-build");
    id = sql("select id from public.recipe_runs where recipe = 'land' and event ->> 'recipe_run_id' = :'id';", { id: built.recipe_run_id });
  }
  runs.push(id);
  const landed = await follow(id, () => ({}));
  const { land } = landed.outputs;
  expect(land.landed.some(({ commit }) => commit === built.outputs.build.commit), `land did not land the commit: ${JSON.stringify(land)}`);
  passed("Recipes blind-build and land: built twice, picked, reviewed, landed", built, landed);
}

async function visualEvidence() {
  const change = await thread(
    "Recipe check: a front-end change",
    "On the sign-in page, apps/web/app/(plain)/sign-in/page.tsx, add one short sentence under the heading that says what anvil is. Use what packages/ui already has. Change nothing else, and commit it.",
  );
  let pictures = [];
  const run = await start(
    "visual-evidence",
    {
      branch: change.branch,
      commit: change.commit,
      thread_id: change.id,
      title: "Say what anvil is on the sign-in page",
      base: SCRATCH,
      routes: ["/sign-in"],
      setup: "npm ci --ignore-scripts --no-audit --no-fund && npx turbo run build --filter=web^...",
      start: "cd apps/web && npx next dev",
    },
    async ({ show }) => {
      pictures = [];
      for (const { thread_id, name, sha256 } of show) {
        const { artifacts } = await call("artifacts", { thread_id });
        const file = artifacts.find((item) => item.name === name);
        const bytes = Buffer.from(await (await fetch(file.url)).arrayBuffer());
        expect(createHash("sha256").update(bytes).digest("hex") === sha256, `${name} is not the file that was shown`);
        if (name.endsWith("summary.json")) {
          const { pictures: compared } = JSON.parse(bytes.toString());
          expect(compared.length === 2 && compared.every(({ changed_pixels }) => changed_pixels > 0), `The pictures show no change: ${bytes}`);
        }
        mkdirSync(PICTURES, { recursive: true });
        writeFileSync(`${PICTURES}/${basename(name)}`, bytes);
        pictures.push(`${name} ${bytes.length} bytes ${sha256}`);
      }
      expect(pictures.filter((name) => name.includes(".png")).length === 6, `Six pictures were expected: ${pictures}`);
      return { choice: "open" };
    },
  );
  expect(run.outputs.evidence.opened === true, `visual-evidence opened nothing: ${JSON.stringify(run.outputs)}`);
  console.log(pictures.join("\n"));
  passed("Recipe visual-evidence: before and after at two sizes, approved, pull request opened", run);
}

// What a bot does that never saw this repository: save a recipe, start it, edit it while it runs, and delete it. It has no
// thread and changes nothing, so it runs every time.
async function savedByABot() {
  const recipe = `anvil check ${Date.now()}`;
  const source = (word) => `export default {
  title: "Check of anvil",
  description: "Says one word before and after a wait.",
  jobs: {
    say: {
      async run({ step, wait }) {
        const before = await step("before", () => ({ outputs: { word: "${word}" } }));
        await wait("go-on", { ask: "Go on?", choices: ["yes"] });
        const after = await step("after", () => ({ outputs: { word: "${word}" } }));
        return { outputs: { said: before.outputs.word + " " + after.outputs.word } };
      },
    },
  },
};`;
  const { version } = await call("save_recipe", { recipe, project: "anvil", source: source("one") });
  const run = await start(recipe, {}, async () => {
    await call("save_recipe", { recipe, project: "anvil", source: source("two"), base_version: version });
    const refusal = await call("save_recipe", { recipe, project: "anvil", source: source("three"), base_version: version }).then(() => "no error", (error) => error.message);
    expect(refusal.includes("latest version is"), `A save over a newer version got ${refusal}`);
    await call("delete_recipe", { recipe, project: "anvil" });
    return { choice: "yes" };
  });
  expect(run.outputs.say.said === "one one", `An edit changed an open run: ${JSON.stringify(run.outputs)}`);
  console.log("A recipe was saved, started, edited and deleted while it ran, and its run kept its version");
}

const CHECKS = { "one-pr": onePr, "blind-build": blindBuild, "visual-evidence": visualEvidence };

async function cleanUp() {
  for (const { recipe_run_id: id } of (await call("status", {})).recipe_runs.filter((run) => runs.includes(run.recipe_run_id))) {
    await call("cancel", { recipe_run_id: id, reason: "The check ended" });
  }
  for (const id of runs) {
    const { records } = await statusOf(id);
    for (const { outputs } of records) {
      for (const branch of [outputs?.delivery?.branch, outputs?.staging?.branch, outputs?.branch]) if (branch) branches.add(branch);
    }
  }
  const present = execFileSync("git", ["ls-remote", "--heads", `https://github.com/${REPOSITORY}.git`], { encoding: "utf8" });
  const left = present.split("\n").map((line) => line.split("refs/heads/")[1]).filter((name) => branches.has(name) || name?.startsWith(`anvil-queue/${SCRATCH}/`));
  if (left.length) await start("tidy", { branches: left });
  console.log(`Deleted ${left.length} branches: ${left.join(", ")}`);
}

// The test endpoints of the bot, at an address that answers any POST with 200. Returns when the endpoint began to listen.
async function listen(name) {
  await call("register_webhook", { name, url: `${ORIGIN}/api/github/ready?endpoint=${name}` }).catch((error) => {
    throw new Error(`${error.message} This check needs ${new URL(ORIGIN).host} in ANVIL_WEBHOOK_HOSTS.`);
  });
  return sql("select clock_timestamp();");
}

// In the database, so that they also go when the token of the bot has ended.
const stopListening = () =>
  sql(`delete from public.webhook_endpoints where bot_id in (select id from public.clients where owner_id = ${E2E_ID} and name = :'bot');`, { e2e: E2E, bot: BOT });

// Every event since there were two endpoints has to reach both, with one id. Those before it reached the first one. A try
// that failed is repeated after 5 minutes.
async function heardByBoth(first, second) {
  const look = () =>
    JSON.parse(
      sql(
        `select coalesce(json_agg(heard order by heard.occurred_at, heard.endpoint), '[]') from (
           select o.id, o.type, o.recipe_run_id, o.occurred_at, o.occurred_at >= :'second' as for_both, e.name as endpoint, o.delivery, o.attempts,
             o.last_status as status, o.last_error as error, o.settled_at
           from public.webhook_outbox o join public.webhook_endpoints e on e.id = o.endpoint_id
           join public.clients c on c.id = e.bot_id
           where c.owner_id = ${E2E_ID} and c.name = :'bot' and o.occurred_at >= :'first') heard;`,
        { e2e: E2E, bot: BOT, first, second },
      ),
    );
  let rows = look();
  for (const started = Date.now(); rows.some(({ delivery }) => delivery === "pending") && Date.now() - started < 10 * 60_000; rows = look()) await pause(LOOK_MS);

  const events = [...Map.groupBy(rows, ({ id }) => id).values()];
  const lines = events.map((sent) =>
    [`${sent[0].type} ${sent[0].id}:`, sent.map(({ endpoint, delivery, status, error, settled_at }) => [endpoint, delivery, status, error, settled_at].filter(Boolean).join(" ")).join(", ")].join(" "),
  );
  const reached = (sent, endpoint) => sent.some((row) => row.endpoint === endpoint && row.delivery === "delivered");
  const missed = lines.filter((_, index) => !reached(events[index], "first") || (events[index][0].for_both && !reached(events[index], "second")));
  expect(!missed.length, `Not every event reached both endpoints:\n${missed.join("\n")}`);
  for (const both of [false, true]) {
    for (const type of ["input.needed", "recipe.finished"]) {
      expect(events.some(([event]) => event.for_both === both && event.type === type), `No ${type} was sent with ${both ? "two endpoints" : "one endpoint"}`);
    }
  }

  const refusal = await call("remove_webhook", {}).then(() => "no error", (error) => error.message);
  expect(refusal.includes("Say which one"), `Removing one of two endpoints without its name got ${refusal}`);
  await call("remove_webhook", { webhook: "second" });
  const left = (await call("list_webhooks", {})).webhooks.map(({ name }) => name).join(" ");
  expect(left === "first", `After the second endpoint was removed, these are left: ${left}`);

  // The endpoints from before a bot could have several have the id of their bot. They belong to people, so this only says it.
  const earlier = sql(
    `select string_agg(last.said, E'\\n') from public.webhook_endpoints e cross join lateral (
       select concat_ws(' ', o.type, o.id || ':', o.delivery, o.last_status, o.last_error, o.occurred_at) as said
       from public.webhook_outbox o where o.endpoint_id = e.id order by o.occurred_at desc limit 1) last
     where e.id = e.bot_id;`,
  );
  publish("Every event reached both webhook endpoints of a bot", [...lines, "The last event of each endpoint from before there could be several:", earlier || "none"].join("\n"));
}

async function checkStored() {
  const waiting = Object.keys(CHECKS).filter((recipe) => versions[recipe] && !hasPassed(recipe));
  console.log(waiting.length ? `Recipes to check: ${waiting.join(", ")}` : "Every recipe passed with its current version");
  if (!waiting.length) return [];
  grant();
  try {
    await thread("Recipe check: a scratch branch", "Create the file recipe-check.md with this one line: A branch to check recipes on. Commit it.", SCRATCH);
    /** @type {{ status: string, reason?: any }[]} */
    const results = await Promise.allSettled(waiting.map((recipe) => CHECKS[recipe]()));
    return results.flatMap(({ status, reason }, index) => (status === "rejected" ? [`${waiting[index]}: ${reason.message}`] : []));
  } finally {
    await cleanUp().catch((error) => console.log(`::warning::The scratch branches were not all deleted: ${error.message}`));
    ungrant();
  }
}

export async function checkRecipes() {
  const { recipes } = await call("list_recipes", { project: "anvil" });
  versions = Object.fromEntries(recipes.map(({ recipe, version }) => [recipe, version]));
  const problems = [];
  const attempt = (what, work) => work().catch((error) => void problems.push(`${what}: ${error.message}`));
  // A check that was killed leaves its own.
  stopListening();
  try {
    const first = await attempt("The first webhook endpoint", () => listen("first"));
    await attempt("A recipe saved by a bot", savedByABot);
    const second = first && (await attempt("The second webhook endpoint", () => listen("second")));
    if (second) await attempt("A recipe saved by a bot with two webhook endpoints", savedByABot);
    problems.push(...((await attempt("The stored recipes", checkStored)) ?? []));
    if (second) await attempt("Two webhook endpoints", () => heardByBoth(first, second));
  } finally {
    stopListening();
  }
  return problems;
}
