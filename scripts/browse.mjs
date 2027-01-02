import { execFileSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { useAccess } from "./browse-access.mjs";
import { useFlows } from "./browse-flows.mjs";
import { chooseSonnet } from "./browse-models.mjs";
import { finishing, make, usePlaces } from "./browse-places.mjs";
import { useTokens } from "./browse-tokens.mjs";
import { chosenOf, isChosen, markFailed, sayHowToRepeat } from "./checks.mjs";
import { E2E, e2eToken, KEEP_MACHINE, query, signInAs } from "./production.mjs";

// Playwright is a tool of the runner, found through NODE_PATH, and not a dependency of anvil.
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? "playwright");

const SITE = process.env.SITE ?? "https://anvil.bixku.dev";
const FOLDER = process.argv[2] ?? "browse";
// Each round opens six pages of its own, and a page costs the website more than anything else that this check asks.
const RUNS = 3;
const IDLE_MS = 3000;
const ANSWER_MS = 10 * 60_000;
const OFF_MS = 5 * 60_000;
const WIDE = { width: 1440, height: 900 };
const SMALL = { width: 1024, height: 640 };
const NARROW = { width: 390, height: 844 };
const THEMES = ["light", "dark"];
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const ANDROID = "Mozilla/5.0 (Linux; Android 16; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";
// Chromium with the size, the touch and the name of a phone. It is not Safari, and it has no keyboard of its own.
const PHONES = [
  { viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, userAgent: IPHONE },
  { viewport: { width: 375, height: 667 }, deviceScaleFactor: 2, userAgent: IPHONE },
  { viewport: { width: 412, height: 915 }, deviceScaleFactor: 2.625, userAgent: ANDROID },
  { viewport: { width: 852, height: 393 }, deviceScaleFactor: 3, userAgent: IPHONE },
];
// Where "Latest message" is looked at.
const LATEST = [NARROW, PHONES[0].viewport, PHONES[1].viewport, SMALL, WIDE];
// What a keyboard leaves of the height of a phone.
const WITH_KEYBOARD = 0.6;
const TOUCH_PX = 44;
// What the page of Settings lists on a phone, in this order. General is that page itself.
const SECTIONS = ["Claude accounts", "OpenCode accounts", "Secrets", "Bots and tokens", "Projects and write access", "Dev servers", "Approving for you", "Audit log"];
const SLOW_MS = 1000;
// A person sees this as at once. The runner is slower than most computers, so it gets a little more than 100 ms.
const AT_ONCE_MS = 150;
// A person who opens anvil in several tabs signs in more than once at the same time.
const SIGN_INS = 4;
const NEW_THREADS = 10;
// How long the answer to a new thread is held back, to see what a person can do meanwhile.
const HELD_MS = 5000;
// Beside a keyboard on a phone held sideways, this share of the height may be something else than conversation.
const SIDEWAYS_REST = 35;
// Text of a table that takes several lines needs at least this width to be read.
const COLUMN_PX = 160;

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

// The release tag is written after the website is deployed.
function deployed() {
  const [line = ""] = git("ls-remote", "--tags", "--sort=-version:refname", "origin", "refs/tags/release-*").split("\n");
  const [commit, tag = ""] = line.split("\t");
  return `${tag.replace("refs/tags/", "")} (${commit})`;
}

sayHowToRepeat("browser");
const browser = await chromium.launch();
const nonce = randomInt(100_000, 1_000_000);
const crashes = [];
const checks = [];
const shares = [];
const newThreads = [];
// The threads of recipe runs are named by their run, so their machines are found by these.
const flowThreads = new Set();
mkdirSync(FOLDER, { recursive: true });

async function open(viewport, address = "/threads", device = {}, inside = browser, person = cookies) {
  const context = await inside.newContext({ viewport, ...device });
  await context.addCookies(person);
  const page = await context.newPage();
  page.on("pageerror", (error) => crashes.push(`${new URL(page.url()).pathname}: ${error.message}`));
  await page.goto(`${SITE}${address}`, { waitUntil: "commit" });
  return page;
}

function check(name, passed, found = "") {
  checks.push({ name, passed, found: String(found) });
  console.log(`${passed ? "Passed" : "FAILED"}: ${name}${found === "" ? "" : ` (${found})`}`);
}

const token = e2eToken();

const cookiesOf = (pairs) =>
  pairs.map((pair) => {
    const at = pair.indexOf("=");
    return { name: pair.slice(0, at), value: pair.slice(at + 1), url: SITE };
  });

const sessionOf = async (person) => cookiesOf(await signInAs(person, token));

// Playwright writes the headers of a failed request into its error, so the token goes through fetch.
async function signIn() {
  const sessions = await Promise.all(
    Array.from({ length: SIGN_INS }, async () => {
      const from = performance.now();
      const response = await fetch(`${SITE}/api/e2e/session`, { method: "POST", headers: { Authorization: `Bearer ${token}` } });
      const ms = Math.round(performance.now() - from);
      const pairs = response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]);
      const used = response.ok ? (await fetch(`${SITE}/api/threads`, { headers: { Cookie: pairs.join("; ") }, redirect: "manual" })).status : "not used";
      return { status: response.status, used, ms, pairs };
    }),
  );
  check(
    `${SIGN_INS} sign-ins at the same time all work`,
    sessions.every(({ status, used }) => status === 200 && used === 200),
    sessions.map(({ status, used, ms }) => `${status} in ${ms} ms, session ${used}`).join("; "),
  );
  const good = sessions.find(({ used }) => used === 200);
  if (!good) throw new Error("No sign-in worked");
  return cookiesOf(good.pairs);
}

const cookies = await signIn();
const headers = {
  Cookie: cookies.map(({ name, value }) => `${name}=${value}`).join("; "),
  Origin: SITE,
  "Content-Type": "application/json",
};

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
    const button = /** @type {HTMLButtonElement} */ ([...document.querySelectorAll("button")].find((found) => found.offsetParent && found.textContent.trim() === "Send"));
    const there = () =>
      [.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll("article[aria-label=Request]"))].some((article) => article.innerText.includes(written)) &&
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

const isCreation = (request) => request.method() === "POST" && request.url() === `${SITE}/api/threads`;

// Follows the request that stores a new thread. Ask before Send is pressed.
function storing(page) {
  return page.waitForResponse((response) => isCreation(response.request()), { timeout: 60_000 }).then(async (response) => {
    await response.finished();
    return { status: response.status(), ms: Math.round(response.request().timing().responseEnd), server: response.headers()["server-timing"] ?? "" };
  });
}

// The browser names the thread, so the address waits for nobody.
async function checkStored(page, stored) {
  const { pathname } = new URL(page.url());
  const { status, ms, server } = await stored;
  check("A new thread has its address before anvil answers, and is stored under it", /^\/threads\/thr_/.test(pathname) && status === 200, `anvil answered ${status} in ${ms} ms, ${server}`);
}

// Null only when anvil says that it does not exist. Any other failure may be asked again, as the pages of anvil do, and
// each one is told with its time. When none of the tries worked it is an error that says what anvil answered.
const viewOf = async (href) => {
  const answers = [];
  for (let wait = 250; ; wait *= 2) {
    const since = Date.now();
    const response = await fetch(`${SITE}/api${href}`, { headers });
    if (response.ok) return response.json();
    if (response.status === 404) return null;
    const took = Date.now() - since;
    answers.push(`${response.status} at ${new Date().toISOString()} after ${took} ms (${response.headers.get("server-timing") ?? "no timing"})`);
    console.log(`::warning::anvil did not answer ${href}: ${answers.at(-1)}`);
    if (answers.length === 6) throw new Error(`${href} could not be read: ${answers.join(", ")}`);
    await pause(Math.max(wait, Math.min(took, 5000)));
  }
};

async function begin(prompt) {
  const page = await open(WIDE);
  await page.waitForLoadState("load");
  await page.getByRole("button", { name: /^Project:/ }).click();
  await page.getByRole("menuitemradio", { name: "No project" }).click();
  await chooseSonnet(page);
  const stored = storing(page);
  const ms = await send(page, "Ask for anything", prompt);
  const early = await page.evaluate(() => ({
    title: document.querySelector("[data-fill] h1")?.textContent,
    composer: [...document.querySelectorAll("textarea")].some((found) => found.offsetParent && innerHeight - found.getBoundingClientRect().bottom < 100),
  }));
  check("A new thread looks like one at once", early.title && early.composer && ms <= AT_ONCE_MS, `${ms} ms`);
  await checkStored(page, stored);
  return page;
}

async function create(prompt) {
  const page = await begin(prompt);
  await page.waitForURL(/\/threads\/[^/?]+$/, { timeout: 60_000 });
  const { pathname } = new URL(page.url());
  console.log(`Created ${pathname}`);
  await query(KEEP_MACHINE, { id: path.basename(pathname) });
  return { page, path: pathname };
}

const claudeIn = (page) => page.getByRole("article", { name: "Claude" });
const headerOf = (page) => page.locator("[data-fill] header");
const rowOf = (page, href) => page.locator(`nav[aria-label=Threads]:visible a[href="${href}"]`);
const sumOf = () => {
  const b = randomInt(100, 1000);
  return { sum: `${nonce} + ${b}`, answer: String(nonce + b) };
};

// Two threads that ended, for what is only read. They are made in the database, so no machine starts for them.
async function answered(name) {
  const { sum, answer } = sumOf();
  const prompt = `Browser check ${nonce} ${name}: reply only with the sum ${sum}. Use no tools.`;
  return { prompt, answer, path: `/threads/${await make(prompt, finishing(answer))}` };
}

// The same answer in a thread that has nothing else, for the phones to read.
const copyOf = async (href) =>
  `/threads/${await make(
    `Browser check ${nonce} long, to read on a phone`,
    `select state from public.transition_thread(:'id', 'finish', 'system', p_detail => (
       select jsonb_build_object('response', detail ->> 'response', 'outputs', '{}'::jsonb)
       from public.thread_history where thread_id = '${path.basename(href)}' and action = 'finish' order by state_version limit 1)) \\gset ended_`,
  )}`;

// The thread on the only machine of this check. Everything that needs an agent happens in it, one after the other.
async function goOn(href) {
  const page = await open(WIDE, href);
  await page.waitForLoadState("load");
  return page;
}

// What Claude does after a message, and not what it did before.
const workAfter = (page, text) =>
  page
    .getByRole("article", { name: "Request" })
    .filter({ hasText: text })
    .locator("xpath=following::article[@aria-label='Claude']")
    .filter({ hasText: /Running|command/ })
    .first();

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
    const boxes = /** @type {[string, Element][]} */ (Object.entries(places).filter(([, element]) => element)).map(([name, element]) => [name, element.getBoundingClientRect()]);
    const cross = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
    return {
      names: boxes.map(([name]) => name),
      pairs: boxes.flatMap(([name, box], index) => boxes.slice(index + 1).filter(([, other]) => cross(box, other)).map(([other]) => `${name} and ${other}`)),
    };
  });

async function checkPlaces(page, state, expected, sizes) {
  for (const viewport of sizes) {
    await page.setViewportSize(viewport);
    await pause(300);
    const { names, pairs } = await covered(page);
    const missing = expected.filter((name) => !names.includes(name));
    check(`Nothing covers the conversation at ${viewport.width}x${viewport.height}, ${state}`, !pairs.length && !missing.length, [...pairs, ...missing.map((name) => `no ${name}`)].join(", "));
  }
  await page.setViewportSize(WIDE);
}

// The text that shows under a button, wherever the conversation was left.
const underLatest = (page) =>
  page.evaluate(() => {
    const button = [...document.querySelectorAll("button")].find((found) => found.offsetParent && found.textContent.trim() === "Latest message");
    if (!button) return ["no button"];
    const place = button.getBoundingClientRect();
    const found = [];
    const texts = document.createTreeWalker(/** @type {Element} */ (document.querySelector("[data-fill]")), NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const { data, parentElement } = /** @type {Text & { parentElement: Element }} */ (texts.currentNode);
      if (!data.trim() || button.contains(parentElement) || parentElement.closest(".sr-only") || !parentElement.checkVisibility({ visibilityProperty: true })) continue;
      const area = parentElement.closest("[role=log], aside")?.getBoundingClientRect() ?? { top: 0, bottom: innerHeight };
      const range = document.createRange();
      range.selectNodeContents(texts.currentNode);
      for (const { top, bottom, left, right } of range.getClientRects()) {
        const height = Math.min(bottom, area.bottom, place.bottom) - Math.max(top, area.top, place.top);
        if (height > 0 && Math.min(right, place.right) > Math.max(left, place.left)) found.push(data.trim().slice(0, 40));
      }
    }
    return found;
  });

async function checkLatest(page, state) {
  for (const viewport of LATEST) {
    await page.setViewportSize(viewport);
    const under = new Set();
    for (const share of [0, 0.17, 0.31, 0.46, 0.63, 0.88]) {
      await page.getByRole("log").evaluate((log, part) => (log.scrollTop = Math.round((log.scrollHeight - log.clientHeight) * part)), share);
      await pause(120);
      for (const text of await underLatest(page)) under.add(text);
    }
    check(`"Latest message" is not on text at ${viewport.width}x${viewport.height}, ${state}`, !under.size, [...under].slice(0, 3).join(", "));
    const drawn = await page.getByRole("button", { name: "Send", exact: true }).evaluate((send) => {
      const { borderStyle, borderWidth, outlineStyle } = getComputedStyle(send);
      return { empty: send.disabled, outlined: (borderStyle !== "none" && borderWidth !== "0px") || outlineStyle !== "none" };
    });
    if (state === "details closed") check(`An empty Send has no outline at ${viewport.width}x${viewport.height}`, drawn.empty && !drawn.outlined);
  }
  await page.setViewportSize(WIDE);
}

const whatIsStored = (id) =>
  query(
    `select jsonb_build_object(
       'state', t.state, 'version', t.state_version, 'failure', t.failure, 'waits_for_claude', public.waits_for_claude(t),
       'history', (select jsonb_agg(concat_ws(' ', h.action, h.created_at) order by h.state_version) from public.thread_history h where h.thread_id = t.id),
       'answer_ends_with', (select right(h.detail ->> 'response', 200) from public.thread_history h
         where h.thread_id = t.id and h.action = 'finish' order by h.state_version desc limit 1),
       'parts', (select count(*) from public.thread_parts p where p.thread_id = t.id),
       'start', (select jsonb_build_object('attempts', r.attempts, 'heartbeat_at', r.heartbeat_at, 'retry_at', r.retry_at, 'last_error', r.last_error, 'no_room', r.no_room)
         from public.thread_runs r where r.thread_id = t.id),
       'machines', (select jsonb_agg(concat_ws(' ', m.id, m.state, 'started', m.started_at, 'seen', m.seen_at) order by m.started_at) from public.machines m where m.thread_id = t.id))
     from public.threads t where t.id = :'id';`,
    { id },
  );

// An answer that never shows can be missing on the machine, in the database or only on the page. The failure says which.
async function seeAnswer(page, href, answer) {
  await claudeIn(page).filter({ hasText: answer }).waitFor({ timeout: ANSWER_MS }).catch(async (error) => {
    const attempt = (look) => look().catch((problem) => `unknown, ${problem.message}`);
    const stored = await attempt(() => whatIsStored(path.basename(href)));
    const shown = await attempt(async () => (await page.getByRole("log").innerText({ timeout: 5000 })).slice(-300));
    await page.screenshot({ path: path.join(FOLDER, "no-answer.png") }).catch(() => {});
    throw new Error(`${error.message}\nThe database has: ${stored}\nThe page ends with: ${shown}`);
  });
}

// A conversation that is longer than the screen, with a follow-up, the details and the palette.
async function readALongAnswer() {
  const first = sumOf();
  const { page, path: href } = await create(
    `Browser check ${nonce} long: explain how a pull request works, in markdown and without tools. Use three headings, a numbered list, a table of its states and a TypeScript code block of ten lines. Write at least 400 words. End with the sum ${first.sum}.`,
  );
  await seeAnswer(page, href, first.answer);
  await headerOf(page).getByText("Done").waitFor({ timeout: 30_000 });
  const row = await rowOf(page, href).last().getAttribute("title");
  check("The sidebar says Done when the thread does", /\. Done/.test(row), row);

  const second = sumOf();
  const ms = await send(page, "Ask for a follow-up", `And what is ${second.sum}? Reply only with the sum.`);
  check("A follow-up shows at once and leaves the composer empty", ms <= AT_ONCE_MS, `${ms} ms`);
  await seeAnswer(page, href, second.answer);

  check("The details are closed at first", (await page.getByRole("complementary", { name: "Details" }).count()) === 0);
  await page.getByRole("log").evaluate((log) => (log.scrollTop = 0));
  await page.getByRole("button", { name: "Latest message" }).waitFor();
  await checkPlaces(page, "details closed", ["latest message", "composer"], [WIDE, SMALL, NARROW]);
  await checkLatest(page, "details closed");
  await page.getByRole("log").evaluate((log) => (log.scrollTop = 0));
  await shoot(page, "02-long-conversation");
  await page.locator("[role=log] table").first().evaluate((table) => table.scrollIntoView({ block: "center" }));
  await shoot(page, "12-table", { sizes: [WIDE, SMALL] });
  await page.getByRole("button", { name: "Details", exact: true }).click();
  // On a phone they fill the screen, see useOnAPhone.
  await checkPlaces(page, "details open", ["details", "latest message", "composer"], [WIDE, SMALL]);
  await checkLatest(page, "details open");
  await shoot(page, "05-details", { sizes: [WIDE, SMALL] });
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
  return { path: href };
}

// A thread that a person stops did not fail.
async function stopWhileItWorks(href) {
  const page = await goOn(href);
  const text = 'Run "sleep 280" with Bash and wait for it, then answer with one word.';
  await send(page, "Ask for a follow-up", text);
  await workAfter(page, text).waitFor({ timeout: ANSWER_MS });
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
async function writeWhileItWorks(href) {
  const { sum, answer } = sumOf();
  const page = await goOn(href);
  const task = 'Run "sleep 45" with Bash, and then "sleep 20" as a separate command. A message arrives meanwhile. Do what it asks, then answer.';
  await send(page, "Ask for a follow-up", task);
  await workAfter(page, task).waitFor({ timeout: ANSWER_MS });

  const text = `Add the sum ${sum} to your answer.`;
  const ms = await send(page, "Write to Claude while it works", text);
  check("A message to a running thread shows at once", ms <= AT_ONCE_MS, `${ms} ms`);
  const mine = page.getByRole("article", { name: "Request" }).filter({ hasText: text });
  await mine.filter({ hasText: "Waiting, not read yet" }).waitFor({ timeout: 20_000 });
  await shoot(page, "08-message-waiting", { sizes: [WIDE, NARROW], themes: ["light"] });
  await mine.filter({ hasText: "Delivered" }).waitFor({ timeout: ANSWER_MS });
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ timeout: 1_000 });
  await seeAnswer(page, href, answer);
  if ((await mine.count()) !== 1) throw new Error(`The message is shown ${await mine.count()} times`);
  await headerOf(page).getByText("Done").waitFor({ timeout: 30_000 });
  // What is inside a group shows up once the group is open.
  for (let level = 0; level < 2; level += 1) {
    await page.locator("[role=log] details").evaluateAll((all) => all.forEach((found) => (found.open = true)));
    await pause(200);
  }
  for (const viewport of [WIDE, SMALL, NARROW]) {
    await page.setViewportSize(viewport);
    await page.getByRole("article", { name: "Request" }).filter({ hasText: task }).evaluate((asked) => asked.scrollIntoView({ block: "start" }));
    await shoot(page, "04-tool-calls", { sizes: [viewport] });
  }
  await page.context().close();
}

// Controls that are too small for a finger, fields that make an iPhone zoom in, and pages that scroll sideways.
const misfits = (page) =>
  page.evaluate((least) => {
    const found = document.documentElement.scrollWidth > innerWidth ? ["the page scrolls sideways"] : [];
    for (const element of document.querySelectorAll("a, button, input, textarea, summary")) {
      const { width, height } = element.getBoundingClientRect();
      const name = `${element.tagName.toLowerCase()} ${(element.ariaLabel || element.textContent).trim().slice(0, 30)}`;
      // A link inside a sentence is as high as its line.
      if (!width || !element.checkVisibility({ visibilityProperty: true }) || element.closest(".sr-only, [role=log] :is(p, li, td)")) continue;
      if (Math.min(width, height) < least - 0.5) found.push(`${name} ${Math.round(width)}x${Math.round(height)}`);
      if (element.matches("input, textarea") && parseFloat(getComputedStyle(element).fontSize) < 16) found.push(`${name} has small text`);
    }
    return found;
  }, TOUCH_PX);

// What is wider than its place says so in words, and no word of a table is split.
const unread = (page) =>
  page.evaluate((least) => {
    const found = [];
    for (const box of document.querySelectorAll("[role=log] [role=group]")) {
      const cue = box.nextElementSibling;
      if (box.scrollWidth - box.clientWidth > 1 && !(cue?.textContent.startsWith("More") && cue.checkVisibility({ visibilityProperty: true }))) found.push(`no cue on ${box.ariaLabel}`);
    }
    const texts = document.createTreeWalker(/** @type {Element} */ (document.querySelector("[role=log]")), NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const text = /** @type {Text & { parentElement: Element }} */ (texts.currentNode);
      if (!text.parentElement.closest("td, th")) continue;
      for (const { 0: word, index } of text.data.matchAll(/\p{L}+/gu)) {
        const range = document.createRange();
        range.setStart(text, index);
        range.setEnd(text, index + word.length);
        if (new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size > 1) found.push(`${word} is split`);
      }
    }
    for (const cell of document.querySelectorAll("[role=log] :is(td, th)")) {
      const range = document.createRange();
      range.selectNodeContents(cell);
      const ends = [...range.getClientRects()].map(({ bottom }) => bottom);
      if (Math.max(...ends) - Math.min(...ends) > 12 && cell.clientWidth < least) found.push(`${cell.textContent.trim().slice(0, 20)} has ${cell.clientWidth} px`);
    }
    return found;
  }, COLUMN_PX);

// Rows that leave little room for the title, that have no words for who cannot see, and states that look the same.
const badRows = (page) =>
  page.evaluate(() => {
    const rows = [.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll("nav[aria-label=Threads] a[href^='/threads/']"))].filter((row) => row.checkVisibility({ visibilityProperty: true }) && row.offsetParent);
    const found = rows.length ? [] : ["no rows"];
    const shapes = new Map();
    for (const row of rows) {
      const [title, words] = [...row.querySelectorAll(":scope > span")];
      const state = words?.textContent.split(",")[0].replace(/^Waiting for (?!room).*/, "Waiting").replace(/^Starting.*/, "Starting") ?? "";
      const share = Math.round((100 * title.clientWidth) / row.clientWidth);
      if (share < 70) found.push(`${title.textContent.slice(0, 20)} has ${share}% of the row`);
      if (!words?.matches(".sr-only") || !state) found.push(`${title.textContent.slice(0, 20)} does not say its state`);
      shapes.set(state, /** @type {SVGElement} */ (row.querySelector("svg")).innerHTML);
    }
    if (new Set(shapes.values()).size !== shapes.size) found.push(`${[...shapes.keys()].join(", ")} share a shape`);
    return { found, states: [...shapes.keys()].join(", ") };
  });

// The share of the screen that is not conversation.
const shareOf = (page) =>
  page.evaluate(() => {
    const { clientHeight } = /** @type {Element} */ (document.querySelector("[role=log]"));
    return { screen: innerHeight, conversation: clientHeight, rest: Math.round(100 - (100 * clientHeight) / innerHeight) };
  });

// The only page for a person who is not signed in, so no other part of this check opens it.
async function openSignIn() {
  // One page for the phones and one for a computer. It takes every size and theme without asking the website again.
  for (const viewports of [PHONES.map((phone) => phone.viewport), [WIDE]]) {
    const touch = viewports[0] !== WIDE;
    const context = await browser.newContext({ viewport: viewports[0], isMobile: touch, hasTouch: touch });
    const page = await context.newPage();
    await page.goto(SITE);
    await page.getByRole("button", { name: "Sign in with passkey" }).waitFor();
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      for (const colorScheme of THEMES) {
        const size = `${viewport.width}x${viewport.height}`;
        await page.emulateMedia({ colorScheme });
        await pause(200);
        const small = touch ? await misfits(page) : [];
        check(`A person who is not signed in can sign in at ${size}, ${colorScheme}`, new URL(page.url()).pathname === "/sign-in" && !small.length, small.slice(0, 3).join(", "));
        await page.screenshot({ path: path.join(FOLDER, `11-sign-in-${size}-${colorScheme}.png`) });
      }
    }
    await context.close();
  }
}

const menuOf = (page) => page.getByRole("dialog", { name: "Threads and pages" });

async function openMenuOf(page) {
  await page.getByRole("button", { name: "Open the menu" }).tap();
  await menuOf(page).waitFor();
}

const withoutProject = async (page) => {
  await page.getByRole("button", { name: /^Project:/ }).tap();
  await page.getByRole("menuitemradio", { name: "No project" }).tap();
};

async function newThread(page) {
  await openMenuOf(page);
  await menuOf(page).getByRole("link", { name: "New thread", exact: true }).tap();
  await withoutProject(page);
}

// A person with a phone: the menu, a long answer, a message, Stop and every section of Settings.
async function useOnAPhone(phone, long, mine) {
  const { width, height } = phone.viewport;
  const size = `${width}x${height}`;
  const on = `at ${size}, touch`;
  const page = await open(phone.viewport, "/threads", { ...phone, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(30_000);
  // The colors change on the same page. Nothing that is measured here depends on them.
  const keep = async (name) => {
    for (const colorScheme of THEMES) {
      await page.emulateMedia({ colorScheme });
      await pause(400);
      await page.screenshot({ path: path.join(FOLDER, `phone-${name}-${size}-${colorScheme}.png`) });
    }
  };
  const log = page.getByRole("log");
  const menu = menuOf(page);
  const openMenu = () => openMenuOf(page);
  const inThread = async () => new URL(page.url()).pathname === long && (await menu.count()) === 0 && (await log.isVisible());

  await page.goto(`${SITE}${long}`);
  await claudeIn(page).first().waitFor();
  await openMenu();
  await keep("1-menu");
  const small = await misfits(page);
  check(`Everything in the menu fits a finger ${on}`, !small.length, small.slice(0, 3).join(", "));
  const rows = await badRows(page);
  check(`The menu gives its width to the titles, and each state has a shape and words ${on}`, !rows.found.length, rows.found.slice(0, 3).join(", ") || rows.states);
  await page.goBack();
  await menu.waitFor({ state: "detached" });
  check(`Back closes the menu and stays in the thread ${on}`, await inThread());
  for (const close of [() => menu.getByRole("button", { name: "Close the menu" }).tap(), () => page.keyboard.press("Escape"), () => page.touchscreen.tap(width - 8, height / 2)]) {
    await openMenu();
    await close();
    await menu.waitFor({ state: "detached" });
    await pause(200);
  }
  const stayed = await inThread();
  await page.goBack();
  await page.waitForURL(`${SITE}/threads`);
  check(`Closing the menu leaves nothing behind for Back ${on}`, stayed);
  await page.goForward();
  await claudeIn(page).first().waitFor();

  const see = (what) =>
    log.locator(what).first().evaluate((element) => {
      const area = element.closest("[role=log]");
      area.scrollTop += element.getBoundingClientRect().top - area.getBoundingClientRect().top - 56;
    });
  await see("pre");
  await keep("2-code");
  await see("table");
  await keep("3-table");
  const lost = [...(await unread(page)), ...(await misfits(page)), ...(await underLatest(page))];
  check(`An answer with code and a table can be read ${on}`, !lost.length, lost.slice(0, 3).join(", "));

  await page.getByRole("button", { name: "Details", exact: true }).tap();
  const details = page.getByRole("complementary", { name: "Details" });
  await details.locator("summary", { hasText: "Timeline" }).tap();
  await keep("4-details");
  const whole = (await details.evaluate((aside) => aside.getBoundingClientRect().bottom >= innerHeight - 1)) && !(await log.isVisible());
  await page.goBack();
  await details.waitFor({ state: "detached" });
  check(`The details fill the screen and Back closes them ${on}`, whole && (await inThread()));

  await page.getByRole("button", { name: "Latest message" }).tap();
  await pause(200);
  const before = await shareOf(page);
  const text = page.getByLabel("Ask for a follow-up");
  await text.tap();
  await page.setViewportSize({ width, height: Math.round(height * WITH_KEYBOARD) });
  await pause(300);
  const after = await shareOf(page);
  shares.push({ size, before, after });
  await text.fill("A draft that is longer than one line, to see that the conversation is still there");
  await keep("5-writing");
  const seen = await text.evaluate((area) => area.getBoundingClientRect().bottom <= innerHeight);
  const cramped = await misfits(page);
  const most = height < width ? SIDEWAYS_REST : 50;
  check(
    `Writing with a keyboard leaves ${100 - most}% of the screen to the conversation ${on}`,
    after.rest <= most && seen && !cramped.length,
    [`${after.conversation} of ${after.screen} px`, ...cramped.slice(0, 3)].join(", "),
  );
  await text.fill("");
  await page.setViewportSize(phone.viewport);

  // Sending a new thread from a phone is beginOnAPhone. The message goes to the thread that has a machine.
  await newThread(page);
  await page.getByLabel("Ask for anything").fill("A draft");
  await page.getByLabel("Ask for anything").fill("");
  await page.goto(`${SITE}${mine}`);
  await text.fill('Run "sleep 280" with Bash, then say done.');
  await page.getByRole("button", { name: "Send", exact: true }).tap();
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor();
  await keep("6-sent");
  await page.getByRole("button", { name: "Stop", exact: true }).tap();
  await headerOf(page).getByText("Stopped", { exact: true }).waitFor();
  await page.getByLabel("Ask for a follow-up").waitFor();
  await keep("7-stopped");
  check(`A message can be sent and stopped ${on}`, true);

  await openMenu();
  await menu.getByRole("link", { name: "Settings" }).tap();
  const sections = page.getByRole("navigation", { name: "Sections of Settings" }).getByRole("link");
  await sections.first().waitFor();
  await keep("8-settings");
  const names = (await sections.allInnerTexts()).map((name) => name.trim());
  const wrong = await misfits(page);
  for (const [index, name] of names.entries()) {
    await sections.nth(index).tap();
    await page.getByRole("heading", { level: 1, name }).waitFor();
    await page.getByText("Opening", { exact: true }).waitFor({ state: "detached" });
    await keep(`9-settings-${index + 1}`);
    wrong.push(...(await misfits(page)));
    await page.getByRole("main").getByRole("link", { name: "Settings" }).tap();
    await sections.first().waitFor();
  }
  check(`Every section of Settings opens from the page ${on}`, names.join() === SECTIONS.join() && !wrong.length, wrong.slice(0, 3).join(", ") || names.join(", "));
  await page.context().close();
}

// Each address on its own, as from a bookmark: it answers, stays where it is, and shows its own heading and no error.
async function openSignedIn() {
  const pages = { "/threads": null, "/settings/write": "Projects and write access", "/settings/secrets": "Secrets", "/settings/servers": "Dev servers" };
  for (const [address, heading] of Object.entries(pages)) {
    const page = await open(WIDE, address);
    const shown = heading ? page.getByRole("heading", { level: 1, name: heading }) : page.getByRole("main").getByRole("textbox").first();
    const isShown = await shown.waitFor().then(() => true, () => false);
    const status = await page.evaluate(() => /** @type {PerformanceNavigationTiming} */ (performance.getEntriesByType("navigation")[0]).responseStatus);
    const failed = await page.getByText("could not be loaded").count();
    await page.screenshot({ path: path.join(FOLDER, `signed-in${address.replaceAll("/", "-")}.png`) });
    const { pathname } = new URL(page.url());
    const found = `HTTP ${status} at ${pathname}, ${isShown ? (heading ?? "the composer") : "without its content"}`;
    check(`${address} opens signed in as ${E2E}`, status === 200 && isShown && !failed && pathname === address, found);
    await page.context().close();
  }
}

// Sends a new thread and looks once per frame for its address, and for a composer that takes a letter.
const sendAndGoOn = (page) =>
  page.evaluate(async () => {
    const frame = () => new Promise(requestAnimationFrame);
    const button = /** @type {HTMLButtonElement} */ ([...document.querySelectorAll("button")].find((found) => found.offsetParent && found.textContent.trim() === "Send"));
    const from = performance.now();
    const found = {};
    button.click();
    while (found.address === undefined || found.composer === undefined) {
      if (performance.now() - from > 60_000) throw new Error("The new thread was not usable within 60 s");
      await frame();
      const ms = Math.round(performance.now() - from);
      if (/^\/threads\/[^/]+$/.test(location.pathname)) found.address ??= ms;
      const area = [.../** @type {NodeListOf<HTMLTextAreaElement>} */ (document.querySelectorAll("[data-fill] textarea"))].find((other) => other.offsetParent && !other.disabled);
      if (!area || found.composer !== undefined) continue;
      area.focus();
      document.execCommand("insertText", false, "x");
      await frame();
      if (area.isConnected && area.value === "x") found.composer = Math.round(performance.now() - from);
    }
    document.execCommand("delete");
    return found;
  });

const onPhone = async (phone) => {
  const page = await open(phone.viewport, "/threads", { ...phone, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(30_000);
  await page.waitForLoadState("load");
  await withoutProject(page);
  return page;
};

async function stopThread(href) {
  const { status } = await fetch(`${SITE}/api${href}`, { method: "POST", headers, body: JSON.stringify({ action: "stop" }) });
  const view = await viewOf(href);
  return status === 200 && view?.thread.stopped;
}

// What a new thread is called when it is only stored, shown and stopped. The database reads these words of the e2e user,
// and lets no machine start for it.
const unmanned = (name) => `Browser check ${nonce} without a machine: ${name}, run "sleep 280" with Bash, then say done.`;

// Every one counts, also a slow one. All of them on one page, the way a person starts one after the other.
async function beginOnAPhone() {
  const made = [];
  const page = await onPhone(PHONES[0]);
  try {
    for (let run = 1; run <= NEW_THREADS; run += 1) {
      if (run > 1) await newThread(page);
      await page.getByLabel("Ask for anything").fill(unmanned(`new ${run}`));
      const stored = storing(page);
      const { composer, address } = await sendAndGoOn(page);
      made.push(new URL(page.url()).pathname);
      const { status, ms, server } = await stored;
      newThreads.push({ run, composer, address, stored: ms, status, server });
      console.log(`New thread ${run}: takes text after ${composer} ms, address after ${address} ms, stored ${status} after ${ms} ms (${server})`);
    }
  } finally {
    await page.context().close();
    const stopped = await Promise.all(made.map(stopThread));
    check(`${NEW_THREADS} new threads on a phone were stored, and stopped at the end`, made.length === NEW_THREADS && stopped.every(Boolean), `${stopped.filter(Boolean).length} of ${made.length}`);
  }
  for (const [what, key] of [["takes text again", "composer"], ["has its address", "address"]]) {
    const values = newThreads.map((thread) => thread[key]);
    check(`A new thread on a phone ${what} at once, every time`, Math.max(...values) <= AT_ONCE_MS, `${values.join(", ")} ms`);
  }
}

// What a person does while anvil is slow to store a new thread reaches it afterwards, also when the page is loaded again.
async function useBeforeItExists() {
  for (const closes of [false, true]) {
    const when = closes ? "when the page is loaded again meanwhile" : `when anvil needs ${HELD_MS / 1000} s`;
    const page = await onPhone(PHONES[1]);
    const { promise: held, resolve: release } = /** @type {PromiseWithResolvers<void>} */ (Promise.withResolvers());
    let reached = 0;
    await page.route(`${SITE}/api/threads`, async (route) => {
      if (!isCreation(route.request())) return route.continue();
      reached += 1;
      await held;
      await route.continue().catch(() => {});
    });
    await page.getByLabel("Ask for anything").fill(unmanned(`held ${closes}`));
    const { composer, address } = await sendAndGoOn(page);
    const href = new URL(page.url()).pathname;
    const text = `Also say hello ${randomInt(1000, 10_000)}.`;
    await page.getByLabel("Write to Claude while it works").fill(text);
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    await page.getByRole("article", { name: "Request" }).filter({ hasText: text }).waitFor();
    await page.getByRole("button", { name: "Details", exact: true }).tap();
    await page.getByRole("complementary", { name: "Details" }).waitFor();
    await page.goBack();
    await page.getByRole("button", { name: "Stop", exact: true }).tap();
    await headerOf(page).getByText("Stopped", { exact: true }).waitFor();
    const early = (await viewOf(href)) !== null;
    if (closes) {
      await page.unroute(`${SITE}/api/threads`);
      await page.reload();
    } else await pause(HELD_MS);
    release();
    let view;
    for (const from = Date.now(); Date.now() - from < 60_000 && !view?.thread.stopped; ) {
      await pause(500);
      view = await viewOf(href);
    }
    const kept = JSON.stringify([view?.sent, view?.messages]).split(text).length - 1;
    check(
      `A message and a stop reach a thread that did not exist yet, ${when}`,
      reached > 0 && !early && view?.thread.stopped && kept === 1,
      `text after ${composer} ms, address after ${address} ms, ${view ? "stored" : "never stored"}, ${view?.thread.stopped ? "stopped" : "not stopped"}, message there ${kept} times`,
    );
    await headerOf(page).getByText("Stopped", { exact: true }).waitFor();
    await page.getByRole("article", { name: "Request" }).filter({ hasText: text }).waitFor();
    await page.context().close();
  }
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
    const link = () => [.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll(`a[href="${href}"]`))].find((found) => found.offsetParent);
    const marked = (element, mark) => Object.keys(element).find((key) => key.startsWith(mark));
    // React marks an element while it prepares the page, and takes clicks once all of that is in place. Until the code of
    // the page is there, a click on a link is left to the browser, which loads the whole page and ends this script.
    const isLive = () => {
      const root = marked(document, "__reactContainer$");
      return root !== undefined && !document[root].stateNode.current.memoizedState.isDehydrated;
    };
    const listens = (element) => element && isLive() && marked(element, "__reactProps$") !== undefined;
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
    // A project shows its newest threads, and any thread that starts meanwhile pushes out an older one. A person then presses "more".
    const more = () => [.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll("nav[aria-label=Threads] button"))].filter((found) => found.offsetParent && /^\d+ more$/.test(found.textContent.trim()));
    await until(() => {
      if (link()) return listens(link());
      more().filter(listens).forEach((button) => button.click());
      return false;
    });
    if (shown()) throw new Error(`${href} is already open`);
    const from = performance.now();
    /** @type {HTMLElement} */ (link()).click();
    await until(shown);
    await frame();
    const ms = performance.now() - from;
    // Tells a slow answer of anvil from a slow browser.
    const waited = /** @type {PerformanceResourceTiming[]} */ (performance.getEntriesByType("resource")).filter(({ name, responseEnd }) => name.includes("/api/threads") && responseEnd > from);
    return {
      ms,
      requests: waited.map(({ name, startTime, duration, responseStatus, serverTiming }) => `${new URL(name).pathname} answered ${responseStatus} after ${Math.round(duration)} ms, asked ${Math.round(startTime - from)} ms from the click (${serverTiming.map((part) => `${part.name} ${Math.round(part.duration)}`).join(", ")})`),
    };
  }, target);

async function time(page, way, state, target) {
  const { ms, requests } = await click(page, target);
  if (ms > SLOW_MS) console.log(`Slow: ${way}, ${state}, ${Math.round(ms)} ms. ${requests.join("; ") || "No request was under way"}`);
  return { way, state, ms, requests };
}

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
        times.push(await time(page, way, state, target));
        await page.context().close();
      }
    }
  }

  // The first round only opens everything once.
  const page = await open(WIDE);
  for (let run = 0; run <= RUNS; run += 1) {
    for (const [way, , target] of ways) {
      const timed = await time(page, way, "Warm", target);
      if (run) times.push(timed);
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
  const kinds = ["composer", "address", "stored"].map((key) => newThreads.map((thread) => thread[key]));
  const summary = newThreads.length ? [["Median", ...kinds.map(median)], ["Worst", ...kinds.map((values) => Math.max(...values))]] : [];
  const text = [
    `### Navigation on ${version}`,
    "",
    "Milliseconds from the click to the first frame with the content. Cold: an empty browser, clicked as soon as the page reacts. Loaded: clicked 3 s after the page loaded. Warm: the target was open before.",
    "",
    "| Way | State | Median | Range | Runs |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
    "",
    "### New threads on a phone",
    "",
    "Milliseconds from Send. The composer takes text and the address is there without waiting for anvil. Stored is when anvil answered.",
    "",
    "| Thread | Takes text | Address | Stored | Time inside anvil |",
    "| --- | --- | --- | --- | --- |",
    ...newThreads.map(({ run, composer, address, stored, server }) => `| ${run} | ${composer} | ${address} | ${stored} | ${server} |`),
    ...summary.map(([name, ...values]) => `| ${name} | ${values.join(" | ")} | |`),
    "",
    "### What a phone shows",
    "",
    "The share of the height that is not conversation, with an empty composer at the end of a thread. The second one is with the height that a keyboard leaves, which is simulated.",
    "",
    "| Phone | Whole screen | With a keyboard |",
    "| --- | --- | --- |",
    ...shares.map(({ size, before, after }) => `| ${size} | ${before.rest}%, ${before.conversation} px of conversation | ${after.rest}%, ${after.conversation} px of conversation |`),
    "",
    "### What a person sees",
    "",
    "| Check | Result | Found |",
    "| --- | --- | --- |",
    ...checks.map(({ name, passed, found }) => `| ${name} | ${passed ? "Passed" : "Failed"} | ${found.replaceAll("|", "/")} |`),
  ].join("\n");
  console.log(text);
  writeFileSync(path.join(FOLDER, "timings.json"), JSON.stringify({ site: SITE, version, at: new Date().toISOString(), times, newThreads, shares, checks }, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  if (process.env.GITHUB_ACTIONS) console.log(`::notice title=Navigation on ${version}::${rows.join("%0A")}`);
  const told = ["Takes text", "Address", "Stored"].map((name, index) => `${name}: ${kinds[index].join(", ")} ms. Median ${summary[0]?.[index + 1]}, worst ${summary[1]?.[index + 1]}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::notice title=New threads on a phone::${told.join("%0A")}`);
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
  // Its machine is still on, and says how much it has left.
  await page.getByText(/^[\d.]+ GB free$/).first().waitFor();
  await shoot(page, "10-machines", { themes: ["light"] });
  await page.context().close();

  const phone = await open(NARROW, first.path);
  await phone.waitForLoadState("load");
  await phone.getByRole("button", { name: "Open the menu" }).click();
  await rowOf(phone, first.path).waitFor();
  await shoot(phone, "09-menu", { sizes: [NARROW] });
  await phone.context().close();
}

// Those that wait for room would be tried again every minute for as long as they are there. Also the ones of a check that
// was stopped before it came here.
async function cancelWaiting() {
  const waiting = (await query(
    "select id from public.threads where state = 'queued' and prompt like 'Browser check %' and owner_id = (select user_id from public.people where email = :'e2e');",
    { e2e: E2E },
  )).split("\n").filter(Boolean);
  for (const id of waiting) {
    const { status } = await fetch(`${SITE}/api/threads/${id}`, { method: "POST", headers, body: JSON.stringify({ action: "cancel", reason: "The check ended" }) });
    console.log(`Cancel ${id}: ${status}`);
  }
}

// Threads are never deleted. Stopping ends the work, and anvil destroys the machine of an ended thread by itself.
async function cleanUp() {
  await cancelWaiting();
  await query(
    "update public.threads set keeps_machine = false where keeps_machine and prompt like :'words' || '%' and owner_id = (select user_id from public.people where email = :'e2e');",
    { e2e: E2E, words: `Browser check ${nonce}` },
  );
  const started = Date.now();
  for (;;) {
    // Waiting asks the database, which costs the website nothing.
    const on = (await query(
      `select t.id from public.machines m join public.threads t on t.id = m.thread_id join public.people u on u.user_id = t.owner_id
       where u.email = :'e2e' and m.state in ('starting', 'running')
         and (t.prompt like :'words' || '%' or t.id = any(string_to_array(:'flows', ',')));`,
      { e2e: E2E, words: `Browser check ${nonce}`, flows: [...flowThreads].join() },
    )).split("\n").filter(Boolean);
    // A thread that was just created may not have its machine yet, so an empty answer at once is not enough.
    if (!on.length && Date.now() - started > 15_000) break;
    if (Date.now() - started > OFF_MS) throw new Error(`Still on: ${on.join(", ")}`);
    for (const thread_id of on) {
      const { status } = await fetch(`${SITE}/api/machines`, {
        method: "POST",
        headers,
        body: JSON.stringify({ action: "stop", thread_id }),
      });
      console.log(`Stop ${thread_id}: ${status}`);
    }
    await pause(10_000);
  }
  console.log("The machines of the test threads are off");
}

const version = deployed();
console.log(`${SITE} runs ${version}`);
const problems = [];
try {
  const [first, second] = [await answered("one"), await answered("two")];
  const attempt = (what, work) => work().catch((error) => void problems.push(`${what}: ${error.message}`));
  // Every failure while a part runs is of the check with that name, which then has to run again.
  const broken = () => problems.length + crashes.length + checks.filter(({ passed }) => !passed).length;
  if (broken()) markFailed(...chosenOf("browser"));
  const part = async (name, work) => {
    if (!isChosen(name)) return;
    const before = broken();
    await work();
    if (broken() > before) markFailed(name);
  };
  // One machine for the whole conversation. It is still on for the picture of the machines, and the last part stops it.
  let long;
  await part("conversation", async () => {
    long = await attempt("A long answer", readALongAnswer);
    if (long) await attempt("Writing while it works", () => writeWhileItWorks(long.path));
    await attempt("The pictures", () => photograph(first));
    if (long) await attempt("Stopping it", () => stopWhileItWorks(long.path));
  });
  let times = [];
  await part("pages", async () => {
    // Before the phones start threads of their own: anvil keeps the newest threads ready, and this measures one of those.
    // A failure here does not keep the phones from being looked at.
    times = (await attempt("Measuring", () => measure(first, second))) ?? [];
    await attempt("Tokens issued by bots", () => useTokens({ open, check, shoot, wide: WIDE }));
    await attempt("Signing in", openSignIn);
    await attempt("Signed-in pages", openSignedIn);
    await attempt("New threads", beginOnAPhone);
    await attempt("Before a thread exists", useBeforeItExists);
  });
  await part("access", () => attempt("What a thread can reach", () => useAccess({ site: SITE, open, check, wide: WIDE, nonce, sessionOf })));
  await part("conversation", async () => {
    const places = { open, launch: (options) => chromium.launch(options), check, site: SITE, headers, folder: FOLDER, nonce, atOnce: AT_ONCE_MS, works: long && path.basename(long.path) };
    problems.push(...(await usePlaces(places)));
    if (!long) return;
    const copy = await copyOf(long.path);
    // One after the other, because they write to the same thread.
    for (const phone of PHONES) {
      await attempt(`At ${phone.viewport.width}x${phone.viewport.height}`, () => useOnAPhone(phone, copy, long.path));
    }
  });
  await part("flows", async () => {
    problems.push(
      ...(await useFlows({
        site: SITE, folder: FOLDER, headers, open, check, misfits, viewOf, nonce,
        wide: WIDE, phone: PHONES[0], themes: THEMES, atOnce: AT_ONCE_MS, threads: flowThreads,
      })),
    );
  });
  report(version, times);
  // Every push to main deploys, so this is no defect of anvil. It is told for whoever compares the timings.
  const now = deployed();
  if (now !== version) console.log(`::notice::${now} replaced ${version} during the check, so the timings may mix both`);
} catch (error) {
  problems.push(/** @type {Error} */ (error).message);
} finally {
  await browser.close();
  await cleanUp().catch((error) => problems.push(error.message));
}
problems.push(...checks.filter(({ passed }) => !passed).map(({ name, found }) => [name, found].filter(Boolean).join(": ")), ...new Set(crashes));
for (const problem of problems) {
  console.error(process.env.GITHUB_ACTIONS ? `::error::${problem.replaceAll("\n", "%0A")}` : problem);
}
process.exitCode = problems.length ? 1 : 0;
