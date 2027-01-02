// Watches machines being set up in production, as the e2e user: two new threads, one that is canceled meanwhile, and a dev
// server on Fargate. What the page says is compared with the steps in the database and with the MCP tool status. It fails
// if they differ, and says what it could not look at. Its log has no token, no cookie and no id of a thread.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { sayHowToRepeat } from "./checks.mjs";
import { call, E2E, E2E_ID, e2eToken, FINAL, issue, ORIGIN, pause, query, REPOSITORY, revoke, signInAs } from "./production.mjs";

// Playwright is a tool of the runner, found through NODE_PATH, and not a dependency of anvil.
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? "playwright");

const FOLDER = process.argv[2] ?? "setup-evidence";
const WIDE = { width: 1440, height: 900 };
const SIZES = [WIDE, { width: 393, height: 852 }];
const THEMES = ["light", "dark"];
const MINUTE = 60_000;
// Also while AWS has no room for a moment.
const THREAD_MS = 20 * MINUTE;
// The container of an environment is made once, and takes the longest.
const SERVER_MS = 30 * MINUTE;
const OFF_MS = 5 * MINUTE;
// The website reads the branch and the file of the project from GitHub before a start has a number. The host ends a request
// after this time, so no start comes later.
const BEGIN_MS = Number(process.env.BEGIN_S ?? 300) * 1000;
// Within this the page has to say what the database does.
const LATE_MS = 20_000;
// A new machine needs up to a minute from one step to the next.
const QUIET_MS = Number(process.env.QUIET_S ?? 75) * 1000;
const ESTIMATED = "Estimated from earlier starts";
const PROMPT = "Reply only with the word ready. Use no tools.";
const ON = ["building", "starting", "running"];
// It starts the threads, because status shows a bot only its own.
const BOT = "setup-check";

sayHowToRepeat("setup");
const checks = [];
const problems = [];
const unseen = [];
const evidence = { site: ORIGIN, startedAt: new Date().toISOString(), starts: {} };
mkdirSync(FOLDER, { recursive: true });

function check(name, passed, found = "") {
  checks.push({ name, passed, found: String(found) });
  console.log(`${passed ? "Passed" : "FAILED"}: ${name}${found === "" ? "" : ` (${found})`}`);
}

// The first line of a command that failed is the whole command.
const reason = ({ message }) => message.split("\n").filter((line) => line.trim())[message.startsWith("Command failed") ? 1 : 0] ?? "it failed";
const attempt = (what, work) => work().catch((error) => void problems.push(`${what}: ${reason(error)}`));

const cookies = (await signInAs(1, e2eToken())).map((pair) => {
  const at = pair.indexOf("=");
  return { name: pair.slice(0, at), value: pair.slice(at + 1), url: ORIGIN };
});
const headers = { Cookie: cookies.map(({ name, value }) => `${name}=${value}`).join("; "), Origin: ORIGIN, "Content-Type": "application/json" };

async function post(address, body) {
  const response = await fetch(`${ORIGIN}${address}`, { method: "POST", headers, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`anvil answered ${response.status} to ${body.action}`);
}

const PROJECT = `(select id from public.projects where owner_id = ${E2E_ID} and repository = :'repository' limit 1)`;
const about = { e2e: E2E, repository: REPOSITORY };

// The last start, as it is stored.
const storedOf = async (where, variables) =>
  JSON.parse(
    (await query(
      `select json_build_object('machine', s.machine, 'again', s.again, 'attempt', s.attempt, 'version', s.version, 'beganAt', s.began_at, 'endedAt', s.ended_at, 'expected', s.expected,
         'steps', (select coalesce(json_agg(json_build_object('step', t.step, 'state', t.state, 'beganAt', t.began_at, 'endedAt', t.ended_at, 'note', t.note) order by t.began_at, t.step), '[]')
                   from public.setup_steps t where t.setup_id = s.id))
       from public.setups s where ${where} order by s.id desc limit 1;`,
      variables,
    )) || "null",
  );

const open = async (browser, address) => {
  const context = await browser.newContext({ viewport: WIDE });
  await context.addCookies(cookies);
  const page = await context.newPage();
  page.on("pageerror", (error) => problems.push(`The page broke: ${error.message}`));
  await page.goto(`${ORIGIN}${address}`, { waitUntil: "commit" });
  return page;
};

// A button is there before React took over the page, and a click until then does nothing.
async function press(page, button) {
  await button.waitFor({ timeout: 30_000 });
  await page.waitForFunction(
    () => {
      const root = Object.keys(document).find((key) => key.startsWith("__reactContainer$"));
      return root !== undefined && !document[root].stateNode.current.memoizedState.isDehydrated;
    },
    null,
    { timeout: 30_000 },
  );
  await button.click({ timeout: 30_000 });
}

// What a person reads in the steps, also while they are closed.
const shownOn = (page) =>
  page.evaluate(() => {
    const section = [...document.querySelectorAll('section[aria-label="Setup of the machine"]')].findLast((found) => found.checkVisibility());
    if (!section) return null;
    const steps = [...section.querySelectorAll('ol[aria-label="Steps of the setup"] > li')].map((item) => {
      const [label, state] = item.querySelectorAll("span");
      return { label: label.textContent, state: state.textContent.split(",")[0], time: state.textContent.split(", ")[1] ?? null, says: [...item.querySelectorAll("p")].map((line) => line.textContent) };
    });
    return { title: section.querySelector("summary, [role=status]")?.textContent ?? "", goesOn: !section.querySelector("details"), steps };
  });

async function shoot(page, name) {
  const steps = page.locator('section[aria-label="Setup of the machine"]:visible').last();
  for (const viewport of SIZES) {
    await page.setViewportSize(viewport);
    for (const colorScheme of THEMES) {
      await page.emulateMedia({ colorScheme });
      await pause(300);
      await steps.scrollIntoViewIfNeeded({ timeout: 5_000 }).catch(() => {});
      await page.screenshot({ path: path.join(FOLDER, `${name}-${viewport.width}-${colorScheme}.png`) });
    }
  }
  await page.emulateMedia({ colorScheme: null });
  await page.setViewportSize(WIDE);
}

const inShort = (shown) => shown.steps.filter(({ state }) => !["Pending", "Not reached"].includes(state)).map(({ label, state }) => `${label}: ${state}`).join(", ");

// Follows a start until `isOver`, and keeps each change with its time. Pictures are taken at the first estimate and once
// the machine itself speaks.
async function follow(page, name, { stored, isOver, within, onChange = /** @type {(shown: any) => Promise<void>} */ (async () => {}) }) {
  /** @type {{ changes: { at: string, title: string, steps: string }[], estimates: Set<string>, pictures: string[] }} */
  const seen = { changes: [], estimates: new Set(), pictures: [] };
  const from = Date.now();
  let last = "";
  const picture = async (what) => {
    if (seen.pictures.includes(what)) return;
    seen.pictures.push(what);
    await shoot(page, `${name}-${what}`);
  };
  for (;;) {
    const shown = await shownOn(page);
    if (shown) {
      const words = inShort(shown);
      if (words !== last) {
        last = words;
        seen.changes.push({ at: new Date().toISOString(), title: shown.title, steps: words });
        await onChange(shown);
      }
      const guessed = shown.steps.filter(({ state, says }) => state === "Running" && says.some((line) => line.startsWith(ESTIMATED)));
      for (const { label } of guessed) seen.estimates.add(label);
      if (shown.goesOn && guessed.length) await picture("estimated");
      if (shown.goesOn && shown.steps.slice(4).some(({ state }) => state === "Running")) await picture("running");
    }
    if (await isOver()) break;
    if (Date.now() - from > within) throw new Error(`${name} was not over after ${within / MINUTE} minutes. The page said: ${last || "nothing of a setup"}`);
    await pause(1000);
  }
  evidence.starts[name] = { ...seen, estimates: [...seen.estimates], stored: await stored() };
  return seen;
}

const WORDS = { done: "Done", skipped: "Skipped", failed: "Failed", running: "Running" };

// The end of a start: the page against the database, before and after it is loaded again. Returns what the page says.
async function compare(page, name, stored) {
  let shown;
  let wrong;
  for (const from = Date.now(); ; await pause(1000)) {
    shown = await shownOn(page);
    const { steps } = await stored();
    // The page has the steps in their order and with their names, and the database by what they are, so they meet by their
    // number and by the notes.
    const count = (list, state) => list.filter((step) => step.state === state).length;
    wrong = Object.entries(WORDS).filter(([state, word]) => state !== "running" && count(steps, state) > count(shown?.steps ?? [], word)).map(([, word]) => word);
    const lost = steps.filter(({ note, state }) => note && state !== "running" && !shown?.steps.some(({ says }) => says.includes(note)));
    if (lost.length) wrong.push(`notes of ${lost.map(({ step }) => step).join(", ")}`);
    if (shown && !shown.goesOn && !wrong.length) break;
    if (Date.now() - from > LATE_MS) break;
  }
  check(`${name}: the page says what is stored at the end`, shown && !shown.goesOn && !wrong.length, wrong.length ? `differs in ${wrong.join(", ")}` : shown && `${shown.title}. ${inShort(shown)}`);
  if (!shown) return null;
  await page.reload();
  await page.locator('section[aria-label="Setup of the machine"]:visible').last().waitFor({ timeout: 30_000 });
  const again = await shownOn(page);
  check(`${name}: the steps are the same after a reload`, JSON.stringify(again.steps) === JSON.stringify(shown.steps));
  const closed = page.locator('section[aria-label="Setup of the machine"]:visible').last().locator("details:not([open]) > summary");
  if (await closed.count()) await closed.click();
  await shoot(page, `${name}-end`);
  evidence.starts[name].page = again;
  return again;
}

async function compareWithMcp(name, id, shown) {
  const { setup } = (await call("status", { thread_id: id })).threads[0];
  evidence.starts[name].mcp = setup;
  const told = setup?.steps.map(({ name: label, state }) => `${label}: ${state}`).join(", ");
  const read = shown.steps.map(({ label, state }) => `${label}: ${state === "Not reached" ? "pending" : state.toLowerCase()}`).join(", ");
  check(`${name}: MCP has the same steps as the page`, told === read, told === read ? "" : `MCP: ${told}. Page: ${read}`);
  return setup;
}

// The steps of a start that is over. The last report can come a moment after the end.
async function endOf(name, stored) {
  for (const from = Date.now(); ; await pause(1000)) {
    const end = await stored();
    if (end?.endedAt || Date.now() - from > LATE_MS) {
      if (!end) check(`${name}: its steps are stored`, false, "anvil recorded nothing about this start");
      return end;
    }
  }
}

const inOrder = ({ steps }) => steps.every(({ beganAt, endedAt }) => !endedAt || Date.parse(endedAt) >= Date.parse(beganAt));
const stateOf = (id) => query("select state from public.threads where id = :'id';", { id });

async function startThread(browser) {
  const { thread_id: id } = await call("create_thread", { project: REPOSITORY, prompt: PROMPT, model: "sonnet" });
  return { id, page: await open(browser, `/threads/${id}`), stored: () => storedOf("s.thread_id = :'id'", { id }) };
}

async function watchThread(browser, name, needsEstimate) {
  const { id, page, stored } = await startThread(browser);
  const guesses = [];
  const seen = await follow(page, name, {
    stored,
    within: THREAD_MS,
    isOver: async () => FINAL.includes(await stateOf(id)),
    async onChange({ goesOn }) {
      const { setup } = goesOn ? (await call("status", { thread_id: id })).threads[0] : {};
      guesses.push(...(setup?.steps.filter(({ estimated }) => estimated) ?? []).map(({ name: label, state, usual_ms: ms }) => ({ label, state, ms })));
    },
  });
  evidence.starts[name].mcpEstimates = guesses;
  const end = await endOf(name, stored);
  if (!end) return;
  check(`${name}: the thread is done and its setup too`, (await stateOf(id)) === "done" && end.endedAt && end.steps.every(({ state }) => state === "done" || state === "skipped"), end.steps.map(({ step, state }) => `${step} ${state}`).join(", "));
  check(`${name}: the steps were seen while they went on`, seen.changes.length > 3, `${seen.changes.length} changes`);
  check(`${name}: no step ends before it began`, inOrder(end));
  if (needsEstimate) {
    check(`${name}: the page says that the median is an estimate`, seen.estimates.size > 0, [...seen.estimates].join(", "));
    check(`${name}: MCP marks it as estimated, and never for a step that is over`, guesses.length > 0 && guesses.every(({ state, ms }) => state === "running" && ms !== null));
  }
  const shown = await compare(page, name, stored);
  if (shown) await compareWithMcp(name, id, shown);
  await page.context().close();
}

// The machine of a canceled thread goes on with its boot until it hears of it, and reports that too.
async function quiet(stored) {
  let last = "";
  for (let [from, since] = [Date.now(), Date.now()]; Date.now() - since < QUIET_MS && Date.now() - from < OFF_MS; await pause(2_000)) {
    const now = JSON.stringify(await stored());
    if (now !== last) [last, since] = [now, Date.now()];
  }
}

// A failure that touches nobody else: this thread is canceled as soon as its machine starts.
async function watchCancel(browser) {
  const name = "canceled";
  const { id, page, stored } = await startThread(browser);
  let asked = false;
  await follow(page, name, {
    stored,
    within: THREAD_MS,
    isOver: async () => {
      const setup = asked ? null : await stored();
      // Once AWS took it, however far it is when this looks: the pictures take some seconds.
      if (setup && !setup.endedAt && setup.steps.some(({ step }) => step === "start")) {
        asked = true;
        await post(`/api/threads/${id}`, { action: "cancel" });
      }
      return FINAL.includes(await stateOf(id));
    },
  });
  check(`${name}: it was canceled during its setup`, asked && (await stateOf(id)) === "canceled");
  await quiet(stored);
  if (!(await endOf(name, stored))) return;
  await page.reload();
  const shown = await compare(page, name, stored);
  const failed = shown?.steps.filter(({ state }) => state === "Failed") ?? [];
  check(`${name}: the page names the step that failed and why`, failed.length > 0 && failed.every(({ says }) => says.length > 0) && failed.some(({ label }) => shown.title.includes(label)), `${shown?.title}. ${failed.map(({ label, says }) => `${label}: ${says.join(" ")}`).join("; ")}`);
  if (shown) {
    const setup = await compareWithMcp(name, id, shown);
    check(`${name}: MCP says why too`, setup?.steps.some(({ state, failure }) => state === "failed" && failure));
  }
  await page.context().close();
}

// The row of a dev server stays from one start to the next, and only its number says which start its state is about.
async function serverNow() {
  const [run = "0", state = "none"] = (await query(`select run || ' ' || state from public.dev_servers where project_id = ${PROJECT};`, about)).split(" ").filter(Boolean);
  return { run: Number(run), state };
}
const SETTINGS = "/settings/servers";
// The start that this check asked for, with the number of the one before it.
let asked = null;

// Why anvil did not start it. That it could not be reached says nothing: it can still be starting it.
const refusalOn = (page) =>
  page.evaluate(() => document.querySelector("[role=dialog] [role=alert]")?.textContent ?? null).then(
    (said) => (said?.includes("could not be reached") ? null : said),
    () => null,
  );

// The number of that start, or why there is none. Until one of them is known, the state is still about the one before.
async function begun({ page, before, from }) {
  for (;;) {
    // In this order, because a start that failed has a number and says so in the same place.
    const refused = await refusalOn(page);
    const { run } = await serverNow();
    if (run > before) return { run };
    if (refused) return { refused };
    if (Date.now() - from > BEGIN_MS) return {};
    await pause(1000);
  }
}

async function watchServer(browser) {
  const name = "fargate";
  if ((await query("select is_on from public.dev_server_switch;")) !== "t") return void unseen.push("Fargate: the switch for dev servers is off, and only the admin of anvil can turn it on");
  const { run: before, state } = await serverNow();
  if (ON.includes(state)) return void unseen.push("Fargate: the dev server of the e2e user was already on, and this check did not start it");
  const page = await open(browser, SETTINGS);
  const start = page.getByRole("button", { name: /^Start: / });
  if (!(await start.first().waitFor({ timeout: 30_000 }).then(() => true, () => false))) return void unseen.push("Fargate: Settings offers no dev server to start");
  await press(page, start.first());
  const confirm = page.getByRole("dialog").getByRole("button", { name: "Start", exact: true });
  await confirm.waitFor({ timeout: 30_000 });
  asked = { page, before, from: Date.now() };
  await confirm.click();
  const { run, refused } = await begun(asked);
  check(`${name}: anvil starts it`, run, run ? `start ${run}, after ${Math.round((Date.now() - asked.from) / 1000)} s` : refused ? `anvil refused: ${refused}` : `no start was recorded within ${BEGIN_MS / 1000} s`);
  if (!run) return;
  const stored = () => storedOf(`s.project_id = ${PROJECT} and s.version = :'run'::int`, { ...about, run });
  const isOff = async () => {
    const now = await serverNow();
    return now.run !== run || !ON.includes(now.state);
  };
  await follow(page, name, { stored, within: SERVER_MS, isOver: async () => Boolean((await stored())?.endedAt) || isOff() });
  const end = await endOf(name, stored);
  if (!end) return;
  // One that went off without a word has no end of its own.
  check(`${name}: it runs on Fargate and its setup is over`, end.machine === "fargate" && (end.endedAt || (await isOff())), end.steps.map(({ step, state: how }) => `${step} ${how}`).join(", "));
  // The project decides whether its dev server works without secrets. What counts here is that a failure is told.
  check(`${name}: a step that failed says why`, end.steps.every(({ state: how, note }) => how !== "failed" || note), end.steps.filter(({ state: how }) => how === "failed").map(({ step, note }) => `${step}: ${note}`).join("; "));
  check(`${name}: what ECS said is in the steps`, end.steps.some(({ note }) => /^ECS (says|said) /.test(note ?? "")), end.steps.map(({ note }) => note).filter((note) => note?.startsWith("ECS")).join("; "));
  check(`${name}: no step ends before it began`, inOrder(end));
  await compare(page, name, stored);
}

// Threads are never deleted. Canceling ends the work, and anvil destroys the machine of an ended thread by itself.
async function cleanUp() {
  // Asked of the database, so that one whose answer was lost, or that a killed check left, is among them.
  const threads = (await query(
    `select id from public.threads where settled_at is null and client_id = (select id from public.clients where name = :'bot' and owner_id = ${E2E_ID});`,
    { bot: BOT, e2e: E2E },
  )).split("\n").filter(Boolean);
  for (const id of threads) {
    const state = await stateOf(id);
    if (state && !FINAL.includes(state)) await attempt("Canceling a thread", () => post(`/api/threads/${id}`, { action: "cancel" }));
  }
  const from = Date.now();
  for (;;) {
    const on = (await query("select thread_id from public.machines where thread_id = any(string_to_array(:'ids', ',')) and state in ('starting', 'running');", { ids: threads.join() })).split("\n").filter(Boolean);
    // A thread that was just created may not have its machine yet, so an empty answer at once is not enough.
    if (!on.length && Date.now() - from > 15_000) break;
    if (Date.now() - from > OFF_MS) throw new Error(`${on.length} machines of test threads are still on`);
    for (const thread_id of on) await post("/api/machines", { action: "stop", thread_id }).catch((error) => console.log(error.message));
    await pause(10_000);
  }
  for (const id of threads) await attempt("Settling a thread", () => post(`/api/threads/${id}`, { action: "place", place: { settled: true } }));
  console.log("The machines of the test threads are off, and the threads are settled");
}

async function stopServer(browser) {
  if (!asked) return;
  const { run, refused } = await begun(asked);
  if (refused) return void console.log("The dev server was not started, so there is nothing to stop");
  if (!run) throw new Error("It is not known whether the dev server started. Look at it in Settings");
  for (const from = Date.now(); ON.includes((await serverNow()).state); await pause(5_000)) {
    if (Date.now() - from > OFF_MS) throw new Error("The dev server is still on");
    const page = await open(browser, SETTINGS);
    const stop = page.getByRole("button", { name: /^Stop: / }).first();
    await press(page, stop).catch(() => {});
    // The page says so once AWS did it.
    await stop.waitFor({ state: "detached", timeout: 60_000 }).catch(() => {});
    await page.context().close();
  }
  console.log(`The dev server is off, start ${run}`);
}

const browser = await chromium.launch();
try {
  issue(BOT);
  await attempt("The first thread", () => watchThread(browser, "first", false));
  // The first one is its history.
  await attempt("The second thread", () => watchThread(browser, "second", true));
  await attempt("The canceled thread", () => watchCancel(browser));
  await attempt("The dev server", () => watchServer(browser));
} catch (error) {
  problems.push(reason(/** @type {Error} */ (error)));
} finally {
  await attempt("Stopping the dev server", () => stopServer(browser));
  await attempt("Cleaning up", cleanUp);
  await attempt("Revoking the token of the bot", async () => revoke(BOT));
  await browser.close();
}

problems.push(...checks.filter(({ passed }) => !passed).map(({ name, found }) => [name, found].filter(Boolean).join(": ")));
Object.assign(evidence, { endedAt: new Date().toISOString(), checks, unseen, problems: [...new Set(problems)] });
writeFileSync(path.join(FOLDER, "setup.json"), `${JSON.stringify(evidence, null, 2)}\n`);
const table = [
  "### Setup of machines",
  "",
  "| Check | Result | Found |",
  "| --- | --- | --- |",
  ...checks.map(({ name, passed, found }) => `| ${name} | ${passed ? "Passed" : "FAILED"} | ${found.replaceAll("|", "\\|").replaceAll("\n", " ")} |`),
  "",
  ...unseen.map((what) => `- Not looked at: ${what}`),
].join("\n");
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n`);
const tell = (kind, text) => console.log(process.env.GITHUB_ACTIONS ? `::${kind}::${text.replaceAll("\n", "%0A")}` : `${kind}: ${text}`);
for (const what of unseen) tell("warning", `Not looked at: ${what}`);
for (const problem of evidence.problems) tell("error", problem);
process.exitCode = evidence.problems.length ? 1 : 0;
