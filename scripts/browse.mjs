import { execFileSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

// Playwright is a tool of the runner, found through NODE_PATH, and not a dependency of anvil.
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? "playwright");

const SITE = process.env.SITE ?? "https://anvil.bixku.dev";
const FOLDER = process.argv[2] ?? "browse";
const RUNS = 7;
const IDLE_MS = 3000;
const ANSWER_MS = 10 * 60_000;
const OFF_MS = 5 * 60_000;
const WIDE = { width: 1440, height: 900 };
const NARROW = { width: 390, height: 844 };

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

// The release tag is written after the website is deployed.
function deployed() {
  const [line = ""] = git("ls-remote", "--tags", "--sort=-version:refname", "origin", "refs/tags/release-*").split("\n");
  const [commit, tag = ""] = line.split("\t");
  return `${tag.replace("refs/tags/", "")} (${commit})`;
}

// Playwright writes the headers of a failed request into its error, so the token goes through fetch.
async function signIn() {
  const token = execFileSync(
    "aws",
    ["secretsmanager", "get-secret-value", "--region", "us-east-1", "--secret-id", "anvil/e2e-token", "--query", "SecretString", "--output", "text"],
    { encoding: "utf8" },
  ).trim();
  const response = await fetch(`${SITE}/api/e2e/session`, { method: "POST", headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`The e2e sign-in answered ${response.status}`);
  return response.headers.getSetCookie().map((cookie) => {
    const [pair] = cookie.split(";");
    const at = pair.indexOf("=");
    return { name: pair.slice(0, at), value: pair.slice(at + 1), url: SITE };
  });
}

const cookies = await signIn();
const browser = await chromium.launch();
const nonce = randomInt(100_000, 1_000_000);
const crashes = [];
mkdirSync(FOLDER, { recursive: true });

async function open(viewport, address = "/threads") {
  const context = await browser.newContext({ viewport });
  await context.addCookies(cookies);
  // Threads that ended are in a group that is closed at first, and a closed group has nothing to click.
  await context.addInitScript(() => {
    localStorage["anvil.sidebar"] ??= JSON.stringify({ seen: {}, open: { ":finished": true } });
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => crashes.push(`${new URL(page.url()).pathname}: ${error.message}`));
  await page.goto(`${SITE}${address}`, { waitUntil: "commit" });
  return page;
}

async function start(name) {
  const [a, b] = [nonce, randomInt(100, 1000)];
  const thread = { prompt: `Browser check ${nonce} ${name}: reply only with the sum ${a} + ${b}. Use no tools.`, answer: String(a + b) };
  const page = await open(WIDE);
  await page.waitForLoadState("load");
  await page.getByLabel("Project", { exact: true }).selectOption({ label: "No project" });
  await page.getByLabel("Ask for anything").fill(thread.prompt);
  await page.getByRole("button", { name: "Send" }).click();
  await page.waitForURL(/\/threads\/[^/?]+$/, { timeout: 60_000 });
  thread.path = new URL(page.url()).pathname;
  console.log(`Created ${thread.path}`);
  await page.getByRole("article", { name: "Claude" }).filter({ hasText: thread.answer }).waitFor({ timeout: ANSWER_MS });
  console.log(`${thread.path} answered`);
  await page.context().close();
  return thread;
}

// Writes to a thread while its agent works, the way a person does, and follows the message until it is read.
async function writeWhileItWorks() {
  const [a, b] = [nonce, randomInt(100, 1000)];
  const page = await open(WIDE);
  const shot = async (name) => {
    for (const viewport of [WIDE, NARROW]) {
      await page.setViewportSize(viewport);
      await pause(500);
      await page.screenshot({ path: path.join(FOLDER, `${name}-${viewport.width}x${viewport.height}.png`) });
    }
    await page.setViewportSize(WIDE);
  };
  await page.waitForLoadState("load");
  await page.getByLabel("Project", { exact: true }).selectOption({ label: "No project" });
  await page
    .getByLabel("Ask for anything")
    .fill(`Browser check ${nonce} three: run "sleep 45" with Bash, and then "sleep 20" as a separate command. A message arrives meanwhile. Do what it asks, then answer.`);
  await page.getByRole("button", { name: "Send" }).click();
  await page.waitForURL(/\/threads\/[^/?]+$/, { timeout: 60_000 });
  console.log(`Created ${new URL(page.url()).pathname}`);
  const claude = page.getByRole("article", { name: "Claude" });
  await claude.filter({ hasText: /Bash|sleep/i }).first().waitFor({ timeout: ANSWER_MS });

  const text = `Add the sum ${a} + ${b} to your answer.`;
  await page.getByLabel("Write to Claude while it works").fill(text);
  await page.getByRole("button", { name: "Send" }).click();
  const mine = page.getByRole("article", { name: "Request" }).filter({ hasText: text });
  await mine.filter({ hasText: "Waiting, not read yet" }).waitFor({ timeout: 20_000 });
  await shot("5-message-waiting");
  await mine.filter({ hasText: "Delivered" }).waitFor({ timeout: ANSWER_MS });
  await page.getByRole("button", { name: "Stop" }).waitFor({ timeout: 1_000 });
  await shot("6-message-delivered");
  await claude.filter({ hasText: String(a + b) }).waitFor({ timeout: ANSWER_MS });
  await shot("7-message-answered");
  if ((await mine.count()) !== 1) throw new Error(`The message is shown ${await mine.count()} times`);
  await page.context().close();
  console.log("A message written while the agent worked was read in that turn");
}

const showsThread = ({ path: href, prompt, answer }) => ({
  href,
  inside: "[role=log][aria-label=Conversation]",
  texts: [prompt, answer],
});
const settings = { href: "/settings", inside: "main", texts: ["General", "Manage passkeys"] };
const home = { href: "/threads", inside: "main", texts: ["New thread"] };

// Everything runs inside the page: the click, then one look per frame until the content is there and was painted.
const click = (page, target) =>
  page.evaluate(async ({ href, inside, texts }) => {
    const frame = () => new Promise(requestAnimationFrame);
    const link = () => [...document.querySelectorAll(`a[href="${href}"]`)].find((found) => found.offsetParent);
    const listens = (element) => element && Object.keys(element).some((key) => key.startsWith("__reactProps$"));
    const shown = () => {
      const area = [...document.querySelectorAll(inside)].find((found) => found.offsetParent);
      return area && texts.every((text) => area.innerText.includes(text));
    };
    const patience = performance.now() + 30_000;
    const until = async (ready) => {
      while (!ready()) {
        if (performance.now() > patience) throw new Error(`Waited 30 s for ${href}`);
        await frame();
      }
    };
    await until(() => listens(link()));
    if (shown()) throw new Error(`${href} is already open`);
    const from = performance.now();
    link().click();
    await until(shown);
    await frame();
    return performance.now() - from;
  }, target);

async function measure(first, second) {
  const ways = [
    ["Sidebar to thread", "/threads", showsThread(first)],
    ["Thread to thread", first.path, showsThread(second)],
    ["Thread to settings", first.path, settings],
  ];
  const times = [];

  for (const [state, idle] of [["Cold", 0], ["Loaded", IDLE_MS]]) {
    for (let run = 0; run < RUNS; run += 1) {
      for (const [way, from, target] of ways) {
        const page = await open(WIDE, from);
        if (idle) {
          await page.waitForLoadState("load");
          await pause(idle);
        }
        times.push({ way, state, ms: await click(page, target) });
        await page.context().close();
      }
    }
  }

  // The first round only opens everything once.
  const page = await open(WIDE);
  for (let run = 0; run <= RUNS; run += 1) {
    for (const [way, , target] of ways) {
      const ms = await click(page, target);
      if (run) times.push({ way, state: "Warm", ms });
      await pause(1000);
    }
    await click(page, home);
    await pause(1000);
  }
  await page.context().close();
  return times;
}

const median = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];

function rowsOf(times) {
  const groups = Map.groupBy(times, ({ way, state }) => `${way} | ${state}`);
  return [...groups].map(([name, runs]) => {
    const values = runs.map(({ ms }) => Math.round(ms));
    return `| ${name} | ${median(values)} | ${Math.min(...values)} to ${Math.max(...values)} | ${values.length} |`;
  });
}

function report(version, times) {
  const rows = rowsOf(times);
  const text = [
    `### Navigation on ${version}`,
    "",
    "Milliseconds from the click to the first frame with the content. Cold: an empty browser, clicked as soon as the page reacts. Loaded: clicked 3 s after the page loaded. Warm: the target was open before.",
    "",
    "| Way | State | Median | Range | Runs |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
  console.log(text);
  writeFileSync(path.join(FOLDER, "timings.json"), JSON.stringify({ site: SITE, version, at: new Date().toISOString(), times }, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  if (process.env.GITHUB_ACTIONS) console.log(`::notice title=Navigation on ${version}::${rows.join("%0A")}`);
}

async function photograph(first) {
  for (const viewport of [WIDE, NARROW]) {
    const page = await open(viewport);
    const shot = async (name) => {
      await pause(500);
      await page.screenshot({ path: path.join(FOLDER, `${name}-${viewport.width}x${viewport.height}.png`) });
    };
    const openMenu = async () => {
      if (viewport === NARROW) await page.getByRole("button", { name: "Open the menu" }).click();
      await page.locator("nav[aria-label=Pages]:visible").waitFor();
    };
    await page.waitForLoadState("load");
    await page.getByLabel("Ask for anything").waitFor();
    await shot("1-new-thread");
    await openMenu();
    if (viewport === NARROW) await shot("2-sidebar");
    await page.locator(`nav[aria-label=Threads]:visible a[href="${first.path}"]`).last().click();
    await page.getByRole("article", { name: "Claude" }).filter({ hasText: first.answer }).waitFor();
    await shot("3-conversation");
    await openMenu();
    await page.locator('nav[aria-label=Pages]:visible a[href="/settings"]').click();
    await page.getByText("Manage passkeys").waitFor();
    await shot("4-settings");
    await page.goto(`${SITE}/machines`);
    await page.getByText(/Memory [\d.]+ of [\d.]+ GB free, disk [\d.]+ of [\d.]+ GB free, load/).first().waitFor();
    await shot("8-machines");
    await page.context().close();
  }
}

// Threads are never deleted. Stopping ends the work, and anvil destroys the machine of an ended thread by itself.
async function cleanUp() {
  const headers = {
    Cookie: cookies.map(({ name, value }) => `${name}=${value}`).join("; "),
    Origin: SITE,
    "Content-Type": "application/json",
  };
  const started = Date.now();
  for (;;) {
    const response = await fetch(`${SITE}/api/machines`, { headers });
    if (!response.ok) throw new Error(`The machines could not be listed: ${response.status}`);
    const { machines } = await response.json();
    const on = machines.filter(
      ({ title, state }) => title.includes(`Browser check ${nonce}`) && (state === "starting" || state === "running"),
    );
    // A thread that was just created may not have its machine yet, so an empty answer at once is not enough.
    if (!on.length && Date.now() - started > 15_000) break;
    if (Date.now() - started > OFF_MS) throw new Error(`Still on: ${on.map(({ thread_id }) => thread_id).join(", ")}`);
    for (const { thread_id } of on) {
      const { status } = await fetch(`${SITE}/api/machines`, {
        method: "POST",
        headers,
        body: JSON.stringify({ action: "stop", thread_id }),
      });
      console.log(`Stop ${thread_id}: ${status}`);
    }
    await pause(5000);
  }
  console.log("The machines of the test threads are off");
}

const version = deployed();
console.log(`${SITE} runs ${version}`);
const problems = [];
try {
  const made = await Promise.allSettled([start("one"), start("two"), writeWhileItWorks()]);
  const failed = made.find(({ status }) => status === "rejected");
  if (failed) throw failed.reason;
  const [first, second] = made.map(({ value }) => value);
  await photograph(first);
  report(version, await measure(first, second));
  if (deployed() !== version) problems.push("Another release finished during the check, so the timings may mix both");
} catch (error) {
  problems.push(error.message);
} finally {
  await browser.close();
  await cleanUp().catch((error) => problems.push(error.message));
}
problems.push(...new Set(crashes));
for (const problem of problems) {
  console.error(process.env.GITHUB_ACTIONS ? `::error::${problem.replaceAll("\n", "%0A")}` : problem);
}
process.exitCode = problems.length ? 1 : 0;
