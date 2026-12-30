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
const SMALL = { width: 1024, height: 640 };
const NARROW = { width: 390, height: 844 };
const THEMES = ["light", "dark"];
// A person sees this as at once. The runner draws five pages at the same time, so it gets a little more than the 100 ms of a single one.
const AT_ONCE_MS = 150;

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
const checks = [];
mkdirSync(FOLDER, { recursive: true });

async function open(viewport, address = "/threads") {
  const context = await browser.newContext({ viewport });
  await context.addCookies(cookies);
  const page = await context.newPage();
  page.on("pageerror", (error) => crashes.push(`${new URL(page.url()).pathname}: ${error.message}`));
  await page.goto(`${SITE}${address}`, { waitUntil: "commit" });
  return page;
}

function check(name, passed, found = "") {
  checks.push({ name, passed, found: String(found) });
  console.log(`${passed ? "Passed" : "FAILED"}: ${name}${found === "" ? "" : ` (${found})`}`);
}

async function shoot(page, name, { sizes = [WIDE, SMALL, NARROW], themes = THEMES } = {}) {
  for (const viewport of sizes) {
    await page.setViewportSize(viewport);
    for (const colorScheme of themes) {
      await page.emulateMedia({ colorScheme });
      await pause(400);
      await page.screenshot({ path: path.join(FOLDER, `${name}-${viewport.width}x${viewport.height}-${colorScheme}.png`) });
    }
  }
  await page.emulateMedia({ colorScheme: null });
  await page.setViewportSize(WIDE);
}

// Clicks Send inside the page, and looks once per frame until the message shows and the composer is empty.
async function send(page, label, text) {
  await page.getByLabel(label).fill(text);
  return page.evaluate(async (written) => {
    const frame = () => new Promise(requestAnimationFrame);
    const button = [...document.querySelectorAll("button")].find((found) => found.offsetParent && found.textContent.trim() === "Send");
    const there = () =>
      [...document.querySelectorAll("article[aria-label=Request]")].some((article) => article.innerText.includes(written)) &&
      [...document.querySelectorAll("textarea")].every(({ value }) => !value);
    const from = performance.now();
    button.click();
    while (!there()) {
      if (performance.now() - from > 10_000) throw new Error("The message did not show within 10 s");
      await frame();
    }
    await frame();
    return Math.round(performance.now() - from);
  }, text);
}

async function begin(prompt) {
  const page = await open(WIDE);
  await page.waitForLoadState("load");
  await page.getByRole("button", { name: /^Project:/ }).click();
  await page.getByRole("menuitemradio", { name: "No project" }).click();
  const ms = await send(page, "Ask for anything", prompt);
  const early = await page.evaluate(() => ({
    title: document.querySelector("[data-fill] h1")?.textContent,
    composer: [...document.querySelectorAll("textarea")].some((found) => found.offsetParent && innerHeight - found.getBoundingClientRect().bottom < 100),
  }));
  check("A new thread looks like one at once", early.title && early.composer && ms <= AT_ONCE_MS, `${ms} ms`);
  return page;
}

// One thread begins after the other, so that loading a page does not slow down what is measured on another.
let last = Promise.resolve();

async function create(prompt) {
  const begun = last.then(() => begin(prompt));
  last = begun.catch(() => {});
  const page = await begun;
  await page.waitForURL(/\/threads\/[^/?]+$/, { timeout: 60_000 });
  const { pathname } = new URL(page.url());
  console.log(`Created ${pathname}`);
  return { page, path: pathname };
}

const claudeIn = (page) => page.getByRole("article", { name: "Claude" });
const headerOf = (page) => page.locator("[data-fill] header");
const rowOf = (page, href) => page.locator(`nav[aria-label=Threads]:visible a[href="${href}"]`);
const sumOf = () => {
  const b = randomInt(100, 1000);
  return { sum: `${nonce} + ${b}`, answer: String(nonce + b) };
};

async function start(name) {
  const { sum, answer } = sumOf();
  const prompt = `Browser check ${nonce} ${name}: reply only with the sum ${sum}. Use no tools.`;
  const { page, path: href } = await create(prompt);
  await claudeIn(page).filter({ hasText: answer }).waitFor({ timeout: ANSWER_MS });
  console.log(`${href} answered`);
  await page.context().close();
  return { prompt, answer, path: href };
}

// Everything that has a place of its own on the page of a thread, and what covers something else.
const covered = (page) =>
  page.evaluate(() => {
    const places = {
      header: document.querySelector("[data-fill] header"),
      details: document.querySelector("aside[aria-label=Details]"),
      conversation: document.querySelector("[role=log]"),
      composer: document.querySelector("textarea")?.parentElement,
      "latest message": [...document.querySelectorAll("button")].find((found) => found.textContent.trim() === "Latest message"),
    };
    const boxes = Object.entries(places).filter(([, element]) => element).map(([name, element]) => [name, element.getBoundingClientRect()]);
    const cross = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
    return {
      names: boxes.map(([name]) => name),
      pairs: boxes.flatMap(([name, box], index) => boxes.slice(index + 1).filter(([, other]) => cross(box, other)).map(([other]) => `${name} and ${other}`)),
    };
  });

async function checkPlaces(page, state, expected) {
  for (const viewport of [WIDE, SMALL, NARROW]) {
    await page.setViewportSize(viewport);
    await pause(300);
    const { names, pairs } = await covered(page);
    const missing = expected.filter((name) => !names.includes(name));
    check(`Nothing covers the conversation at ${viewport.width}x${viewport.height}, ${state}`, !pairs.length && !missing.length, [...pairs, ...missing.map((name) => `no ${name}`)].join(", "));
  }
  await page.setViewportSize(WIDE);
}

// Compares where the lines of the conversation are with what was painted there. A line that goes over the top or the
// bottom of it must leave no trace inside, and every line well inside must be there.
async function badLines(page) {
  const lines = await page.evaluate(() => {
    const log = document.querySelector("[role=log]");
    const area = log.getBoundingClientRect();
    const found = [];
    const texts = document.createTreeWalker(log, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const { data, parentElement } = texts.currentNode;
      if (!data.trim() || parentElement.closest(".sr-only")) continue;
      // Code and tables scroll by themselves, so a part of them can be out of sight.
      const holder = parentElement.closest("pre, [role=group]")?.getBoundingClientRect() ?? area;
      const range = document.createRange();
      range.selectNodeContents(texts.currentNode);
      for (const { top, bottom, left, right } of range.getClientRects()) {
        if (holder !== area && (top < holder.top || bottom > holder.bottom)) continue;
        const [x, y] = [Math.ceil(Math.max(left, holder.left)), Math.ceil(Math.max(top, area.top))];
        const [width, height] = [Math.floor(Math.min(right, holder.right)) - x, Math.floor(Math.min(bottom, area.bottom)) - y];
        const cut = top < area.top || bottom > area.bottom;
        // The place of a line that was left out can be empty next to the edge, and so can the start of a line of code.
        const inside = holder === area && top > area.top + 48 && bottom < area.bottom - 48;
        if (width > 8 && height > 1 && (cut || inside)) found.push({ x, y, width, height, cut, text: data.trim().slice(0, 40) });
      }
    }
    return found;
  });
  const picture = (await page.screenshot()).toString("base64");
  return page.evaluate(async ([encoded, places]) => {
    const bytes = Uint8Array.from(atob(encoded), (letter) => letter.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const canvas = new OffscreenCanvas(image.width, image.height).getContext("2d", { willReadFrequently: true });
    canvas.drawImage(image, 0, 0);
    return places.flatMap(({ x, y, width, height, cut, text }) => {
      const pixels = new Uint32Array(canvas.getImageData(x, y, width, height).data.buffer);
      const painted = pixels.some((pixel) => pixel !== pixels[0]);
      return painted === cut ? [`${cut ? "cut" : "missing"}: ${text}`] : [];
    });
  }, [picture, lines]);
}

async function checkLines(page, state) {
  for (const viewport of [WIDE, SMALL, NARROW]) {
    await page.setViewportSize(viewport);
    const bad = new Set();
    for (const colorScheme of THEMES) {
      await page.emulateMedia({ colorScheme });
      // Places that are not a multiple of the height of a line, and both ends.
      for (const part of [0.17, 0.31, 0.46, 0.63, 0.88, 1, 0]) {
        await page.getByRole("log").evaluate((log, share) => (log.scrollTop = Math.round((log.scrollHeight - log.clientHeight) * share)), part);
        await pause(150);
        for (const line of await badLines(page)) bad.add(line);
      }
    }
    check(`No line of the conversation is cut at ${viewport.width}x${viewport.height}, ${state}`, !bad.size, [...bad].slice(0, 3).join(", "));
  }
  await page.emulateMedia({ colorScheme: null });
  await page.setViewportSize(WIDE);
}

// A conversation that is longer than the screen, with a follow-up, the details and the palette.
async function readALongAnswer() {
  const first = sumOf();
  const { page, path: href } = await create(
    `Browser check ${nonce} long: explain how a pull request works, in markdown and without tools. Use three headings, a numbered list, a table of its states and a TypeScript code block of ten lines. Write at least 400 words. End with the sum ${first.sum}.`,
  );
  await claudeIn(page).filter({ hasText: first.answer }).waitFor({ timeout: ANSWER_MS });
  await headerOf(page).getByText("Done").waitFor({ timeout: 30_000 });
  const row = await rowOf(page, href).last().getAttribute("title");
  check("The sidebar says Done when the thread does", /\. Done/.test(row), row);

  const second = sumOf();
  const ms = await send(page, "Ask for a follow-up", `And what is ${second.sum}? Reply only with the sum.`);
  check("A follow-up shows at once and leaves the composer empty", ms <= AT_ONCE_MS, `${ms} ms`);
  await claudeIn(page).filter({ hasText: second.answer }).waitFor({ timeout: ANSWER_MS });

  check("The details are closed at first", (await page.getByRole("complementary", { name: "Details" }).count()) === 0);
  await page.getByRole("log").evaluate((log) => (log.scrollTop = 0));
  await page.getByRole("button", { name: "Latest message" }).waitFor();
  await checkPlaces(page, "details closed", ["latest message", "composer"]);
  await checkLines(page, "details closed");
  await shoot(page, "02-long-conversation");
  await page.getByRole("button", { name: "Details", exact: true }).click();
  await checkPlaces(page, "details open", ["details", "latest message", "composer"]);
  await checkLines(page, "details open");
  await shoot(page, "05-details");
  await page.reload();
  await page.getByRole("complementary", { name: "Details" }).waitFor();
  await page.getByRole("button", { name: "Details", exact: true }).click();

  await page.keyboard.press("Control+k");
  await page.getByRole("combobox").fill(`${nonce}`);
  await page.getByRole("option").first().waitFor();
  await shoot(page, "06-palette");
  await page.getByRole("combobox").fill("machines");
  await page.keyboard.press("Enter");
  await page.waitForURL(`${SITE}/machines`);
  check("The palette opens a page from the keyboard", true);
  await page.context().close();
}

// A thread that a person stops did not fail.
async function stopWhileItWorks() {
  const { page, path: href } = await create(`Browser check ${nonce} stopped: run "sleep 280" with Bash and wait for it, then answer with one word.`);
  await claudeIn(page).filter({ hasText: /Running|command/ }).first().waitFor({ timeout: ANSWER_MS });
  const stops = page.getByRole("button", { name: "Stop", exact: true });
  await page.getByLabel("Write to Claude while it works").fill("Not sent");
  const sends = page.getByRole("button", { name: "Send", exact: true });
  check("Send and Stop are both there while it runs", (await stops.count()) === 1 && (await sends.isEnabled()) && (await stops.isEnabled()));
  await page.getByLabel("Write to Claude while it works").fill("");
  await shoot(page, "03-running-thread");

  await stops.click();
  const says = async (when) => {
    await headerOf(page).getByText("Stopped", { exact: true }).waitFor({ timeout: 30_000 });
    const [header, row] = [await headerOf(page).innerText(), await rowOf(page, href).last().getAttribute("title")];
    check(`A stopped thread says Stopped ${when}`, !/failed/i.test(header + row) && /\. Stopped/.test(row), row);
  };
  await says("at once");
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.reload();
  await says("after the page loads again");
  for (const [filter, expected] of [["Stopped", 1], ["Failed", 0]]) {
    await page.getByRole("button", { name: /^Show:/ }).focus();
    await page.keyboard.press("Enter");
    const option = page.getByRole("menuitemradio", { name: filter });
    await option.waitFor();
    await page.keyboard.type(filter);
    // The menu moves the focus a moment after the key. Enter in that same moment would choose what had the focus before.
    await option.and(page.locator(":focus")).waitFor();
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: `Show: ${filter}` }).waitFor();
    check(`The filter ${filter} ${expected ? "finds" : "leaves out"} a stopped thread`, (await rowOf(page, href).count()) === expected);
  }
  await page.context().close();
}

// Writes to a thread while its agent works, the way a person does, and follows the message until it is read.
async function writeWhileItWorks() {
  const { sum, answer } = sumOf();
  const { page } = await create(
    `Browser check ${nonce} three: run "sleep 45" with Bash, and then "sleep 20" as a separate command. A message arrives meanwhile. Do what it asks, then answer.`,
  );
  await claudeIn(page).filter({ hasText: /Running|command/ }).first().waitFor({ timeout: ANSWER_MS });

  const text = `Add the sum ${sum} to your answer.`;
  const ms = await send(page, "Write to Claude while it works", text);
  check("A message to a running thread shows at once", ms <= AT_ONCE_MS, `${ms} ms`);
  const mine = page.getByRole("article", { name: "Request" }).filter({ hasText: text });
  await mine.filter({ hasText: "Waiting, not read yet" }).waitFor({ timeout: 20_000 });
  await shoot(page, "08-message-waiting", { sizes: [WIDE, NARROW], themes: ["light"] });
  await mine.filter({ hasText: "Delivered" }).waitFor({ timeout: ANSWER_MS });
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ timeout: 1_000 });
  await claudeIn(page).filter({ hasText: answer }).waitFor({ timeout: ANSWER_MS });
  if ((await mine.count()) !== 1) throw new Error(`The message is shown ${await mine.count()} times`);
  await headerOf(page).getByText("Done").waitFor({ timeout: 30_000 });
  // What is inside a group shows up once the group is open.
  for (let level = 0; level < 2; level += 1) {
    await page.locator("[role=log] details").evaluateAll((all) => all.forEach((found) => (found.open = true)));
    await pause(200);
  }
  await page.getByRole("log").evaluate((log) => (log.scrollTop = 0));
  await shoot(page, "04-tool-calls");
  await page.context().close();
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
    "",
    "### What a person sees",
    "",
    "| Check | Result | Found |",
    "| --- | --- | --- |",
    ...checks.map(({ name, passed, found }) => `| ${name} | ${passed ? "Passed" : "Failed"} | ${found.replaceAll("|", "/")} |`),
  ].join("\n");
  console.log(text);
  writeFileSync(path.join(FOLDER, "timings.json"), JSON.stringify({ site: SITE, version, at: new Date().toISOString(), times, checks }, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  if (process.env.GITHUB_ACTIONS) console.log(`::notice title=Navigation on ${version}::${rows.join("%0A")}`);
}

async function photograph(first) {
  const page = await open(WIDE);
  await page.waitForLoadState("load");
  await page.getByLabel("Ask for anything").waitFor();
  await shoot(page, "01-new-thread");
  await page.locator('nav[aria-label=Pages]:visible a[href="/settings"]').click();
  await page.getByText("Manage passkeys").waitFor();
  await shoot(page, "07-settings");
  await page.goto(`${SITE}/machines`);
  await page.getByText(/Memory [\d.]+ of [\d.]+ GB free, disk [\d.]+ of [\d.]+ GB free, load/).first().waitFor();
  await shoot(page, "10-machines", { themes: ["light"] });
  await page.context().close();

  const phone = await open(NARROW, first.path);
  await phone.waitForLoadState("load");
  await phone.getByRole("button", { name: "Open the menu" }).click();
  await rowOf(phone, first.path).waitFor();
  await shoot(phone, "09-menu", { sizes: [NARROW] });
  await phone.context().close();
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
  const made = await Promise.allSettled([start("one"), start("two"), writeWhileItWorks(), readALongAnswer(), stopWhileItWorks()]);
  problems.push(...made.filter(({ status }) => status === "rejected").map(({ reason }) => reason.message));
  const [first, second] = made.map(({ value }) => value);
  if (first) await photograph(first);
  report(version, first && second ? await measure(first, second) : []);
  if (deployed() !== version) problems.push("Another release finished during the check, so the timings may mix both");
} catch (error) {
  problems.push(error.message);
} finally {
  await browser.close();
  await cleanUp().catch((error) => problems.push(error.message));
}
problems.push(...checks.filter(({ passed }) => !passed).map(({ name, found }) => [name, found].filter(Boolean).join(": ")), ...new Set(crashes));
for (const problem of problems) {
  console.error(process.env.GITHUB_ACTIONS ? `::error::${problem.replaceAll("\n", "%0A")}` : problem);
}
process.exitCode = problems.length ? 1 : 0;
