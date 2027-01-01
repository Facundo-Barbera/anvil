// What a person sees when the database fails after their session was checked. It builds anvil and serves it on this machine
// with a stand-in for Supabase that can fail, so it touches nothing of production and anvil has no switch for failures.
// Run it with: node scripts/browse-outage.mjs [folder for the screenshots]. See docs/e2e.md.
import { execFileSync, spawn } from "node:child_process";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { text as readText } from "node:stream/consumers";

// Playwright is a tool of the machine, found through NODE_PATH or PLAYWRIGHT, and not a dependency of anvil.
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? "playwright");

const FOLDER = process.argv[2] ?? "artifacts/outage";
const ROOT = path.join(import.meta.dirname, "..");
const WEB = path.join(ROOT, "apps/web");
const DATABASE_PORT = 54399;
const DATABASE = `http://127.0.0.1:${DATABASE_PORT}`;
const SITE_PORT = 3199;
const SITE = `http://localhost:${SITE_PORT}`;
const COOKIE = "sb-127-auth-token";
const CODE = "123456";
// Part of every failure of the stand-in. No page may show it.
const INTERNAL = "internal-detail-of-the-database";
const TITLE = "This page could not be loaded";
const WIDE = { viewport: { width: 1440, height: 900 }, colorScheme: "light" };
const PHONE = { viewport: { width: 390, height: 844 }, colorScheme: "dark" };
// anvil gives up a question after 10 s, and a page that waits longer than this does not answer.
const ANSWERS_MS = 30_000;

const MACHINE = "22222222-2222-4222-8222-222222222222";
const THREAD = "33333333-3333-4333-8333-333333333333";
const PROJECT = "44444444-4444-4444-8444-444444444444";

const checks = [];
function check(name, passed, found = "") {
  checks.push(passed);
  console.log(`${passed ? "Passed" : "FAILED"}: ${name}${found === "" ? "" : ` (${found})`}`);
}
const isSeen = (locator, timeout = 20_000) => locator.first().waitFor({ timeout }).then(() => true, () => false);

// The stand-in: the sign-in service, and as much of the database as the pages ask for.
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const coded = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

// The address of a person is made from their id, so that the stand-in keeps nobody.
function session(person, lasts = 3600) {
  const now = Math.floor(Date.now() / 1000);
  const email = `${person}@anvil.test`;
  const claims = { iss: `${DATABASE}/auth/v1`, sub: person, aud: "authenticated", role: "authenticated", email, iat: now, exp: now + lasts, session_id: randomUUID(), amr: [{ method: "otp", timestamp: now }] };
  const body = `${coded({ alg: "ES256", typ: "JWT", kid: "stand-in" })}.${coded(claims)}`;
  const signature = sign("sha256", Buffer.from(body), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
  return { access_token: `${body}.${signature}`, token_type: "bearer", expires_in: lasts, expires_at: now + lasts, refresh_token: randomUUID(), user: { id: person, email, aud: "authenticated", created_at: new Date().toISOString() } };
}
const cookieOf = (value) => ({ name: COOKIE, value: `base64-${coded(value)}`, url: SITE });

const costs = { on_hours: 0, time_usd: 0, address_usd: 0, disk_usd: 0 };
const answers = {
  "/auth/v1/health": {},
  "/auth/v1/otp": {},
  "/auth/v1/.well-known/jwks.json": { keys: [{ ...publicKey.export({ format: "jwk" }), kid: "stand-in", alg: "ES256", use: "sig", key_ops: ["verify"] }] },
  "/rest/v1/rpc/claim_sign_in_attempt": true,
  "/rest/v1/rpc/me": [{ is_test: true }],
  "/rest/v1/rpc/accounts_of": { accounts: [], free_models: [] },
  "/rest/v1/rpc/threads_mark": "1",
  "/rest/v1/rpc/runs_mark": "1",
  "/rest/v1/rpc/new_machine_seconds": 60,
  "/rest/v1/rpc/list_plans": { plans: [], page: 0, total: 0, every: 0, archived: 0, since: null, states: {}, projects: [], authors: [] },
  "/rest/v1/rpc/environment_hours": { builds: 0, hours: 0 },
  "/rest/v1/rpc/dev_server_hours": { starts: 0, hours: 0, cpu_hours: 0, builds: 0, build_hours: 0 },
  "/rest/v1/rpc/machines_of_month": { machines: [], page: 0, total: { ...costs, machines: 0 }, askers: [], uses: [], claude: [], models: [], files: { bytes: 0, usd: 0 }, notices: [], since: null },
  "/rest/v1/dev_server_switch": [{ is_on: true }],
  "/rest/v1/projects": [{ id: PROJECT, name: "example", repository: "example/example", deliver_to_default: false, model: null, effort: null, fast: null }],
  "/rest/v1/people": [{ github_login: null, notice_email: null, settle_after_days: 7 }],
  "/rest/v1/machines": [{ id: MACHINE, thread_id: THREAD, state: "running", thread: { title: "Example" } }],
};

// Everything that is asked once it is known whose session it is.
const AFTER_SESSION = /^(?!\/auth\/|\/rest\/v1\/rpc\/me$)/;
// How the database fails for a person, and which questions do. Each person has their own, so the checks run side by side.
const outages = new Map();
const PERSON = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-9999-[0-9a-f]{12}/;
const newPerson = () => randomUUID().replace(/-[0-9a-f]{4}-(?=[0-9a-f]{12}$)/, "-9999-");

// A question names the person, or comes with their token.
function personOf({ url, headers }) {
  const [, claims = ""] = (headers.authorization ?? "").split(".");
  return (PERSON.exec(decodeURIComponent(url)) ?? PERSON.exec(Buffer.from(claims, "base64url").toString()))?.[0];
}

const database = createServer(async (request, response) => {
  const body = await readText(request).catch(() => "");
  const { pathname } = new URL(request.url, DATABASE);
  const send = (status, value) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
  const outage = outages.get(personOf(request));
  if (outage?.of.test(pathname)) {
    outage.failed += 1;
    if (outage.how === "breaks") return request.socket.destroy();
    if (outage.how === "hangs") return undefined;
    // The answer begins well and its rest is lost.
    if (outage.how === "cuts") {
      response.writeHead(200, { "Content-Type": "application/json", "Content-Length": 1000 });
      return response.write(`[{"name":"${INTERNAL}`, () => request.socket.destroy());
    }
    // What stands before the database answers in its place.
    if (outage.how === "garbles") return response.writeHead(200, { "Content-Type": "text/html" }).end(`<h1>${INTERNAL}</h1>`);
    return send(503, { code: "57P03", message: INTERNAL, details: INTERNAL, hint: null });
  }
  if (pathname === "/auth/v1/verify") return send(200, session(PERSON.exec(body)[0]));
  // A session that ended cannot be renewed here.
  if (pathname === "/auth/v1/token") return send(400, { code: "refresh_token_not_found", message: "Invalid Refresh Token" });
  const value = answers[pathname] ?? [];
  const single = request.headers.accept?.includes("vnd.pgrst.object");
  return send(200, single && Array.isArray(value) ? (value[0] ?? null) : value);
});

// Nothing of this machine reaches the copy, so that it cannot know the real database or any other service.
const environment = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR ?? "/tmp",
  NEXT_TELEMETRY_DISABLED: "1",
  TURBO_TELEMETRY_DISABLED: "1",
  NEXT_PUBLIC_SUPABASE_URL: DATABASE,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "stand-in",
  SUPABASE_SECRET_KEY: "stand-in-secret",
};

async function serve() {
  const next = spawn("node", [path.join(ROOT, "node_modules/next/dist/bin/next"), "start", "--port", String(SITE_PORT)], {
    cwd: WEB,
    env: { ...environment, NODE_ENV: "production" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const log = [];
  for (const stream of [next.stdout, next.stderr]) stream.on("data", (text) => log.push(String(text)));
  for (let tries = 0; tries < 120; tries += 1) {
    if (next.exitCode !== null) break;
    if (await fetch(`${SITE}/sign-in`).then(({ ok }) => ok, () => false)) return { next, log };
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  next.kill();
  throw new Error(`anvil did not start:\n${log.join("").slice(-2000)}`);
}

// Each page with a question that only it asks, so that the layout loads and the page does not. Those without one ask nothing.
const PAGES = {
  threads: { at: "/threads", shows: "textarea", own: /accounts_of/ },
  plans: { at: "/plans", shows: "h1:has-text('Plans')", own: /list_plans/ },
  "new-plan": { at: "/plans/new", shows: "h1:has-text('New plan')" },
  plan: { at: `/plans/${THREAD}`, shows: "h2:has-text('Page not found')", own: /plan_versions|\/plans$|decisions/ },
  machines: { at: "/machines", shows: "h1:has-text('Machines')", own: /machines_of_month/ },
  desktop: { at: `/machines/${MACHINE}/desktop`, shows: "h1:has-text('Desktop: Example')", own: /rest\/v1\/machines$/ },
  settings: { at: "/settings", shows: "h1:has-text('General')", own: /rest\/v1\/people$/ },
  "write-access": { at: "/settings/write", shows: "h1:has-text('Projects and write access')", own: /repository_write_grants/ },
  secrets: { at: "/settings/secrets", shows: "h1:has-text('Secrets')", own: /rest\/v1\/secrets$/ },
  servers: { at: "/settings/servers", shows: "h1:has-text('Dev servers')", own: /rpc\/dev_servers_of/ },
  flows: { at: "/flows", shows: "h2:has-text('No runs yet')", data: /rpc\/runs_mark|recipe_runs/ },
  flow: { at: `/flows/run_${"0".repeat(32)}`, shows: "h2:has-text('There is no flow here')", data: /recipe_runs/ },
  thread: { at: `/threads/${THREAD}`, shows: "h2:has-text('There is no thread here')", data: /rest\/v1\/threads$/ },
  // It has a layout of its own, which asks the database nothing.
  passkeys: { at: "/passkey", shows: "h1:has-text('Your passkeys')", own: /rest\/v1\/people$/, alone: true },
};

const errorPage = (page) => page.getByRole("alert").filter({ hasText: TITLE });
const retry = (page) => errorPage(page).getByRole("button", { name: "Try again" });
const sidebar = (page) => page.getByRole("navigation", { name: "Pages" });
const shoot = (page, title) => page.screenshot({ path: path.join(FOLDER, `${title.replaceAll(/\W+/g, "-")}.png`) });
const clean = (text) => !/internal-detail|57P03|stand-in-secret|\bat \S+ \(.*:\d+:\d+\)/.test(text);
const isPage = (response, body) => (response.headers()["content-type"] ?? "").startsWith("text/html") && !/^\s*Internal Server Error/.test(body);

// Somebody of their own, signed in the way a person does it.
async function signedIn(browser, look = WIDE) {
  const person = newPerson();
  const context = await browser.newContext(look);
  const page = await context.newPage();
  await page.goto(`${SITE}/sign-in`);
  await page.getByLabel("Email").fill(`${person}@anvil.test`);
  await page.getByRole("button", { name: "Email me a code" }).click();
  await page.getByLabel("Code").fill(CODE);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL(`${SITE}/passkey`);
  await page.close();
  return { person, context };
}

const fails = (person, how = "refuses", of = AFTER_SESSION) => outages.set(person, { how, of, failed: 0 });
const recovers = (person) => outages.delete(person);

// Trying again while it still fails leaves the error page there, and after that the page comes back.
async function comesBack(title, page, person, shows) {
  if (outages.get(person).how !== "hangs") {
    const before = outages.get(person).failed;
    await retry(page).click();
    while (outages.get(person).failed === before) await page.waitForTimeout(50);
    check(`${title}: Try again during the failure keeps the error page`, await isSeen(retry(page)));
  }
  recovers(person);
  await retry(page).click();
  check(`${title}: Try again shows the page once the database answers`, (await isSeen(page.locator(shows))) && (await errorPage(page).count()) === 0);
}

async function opens({ person, context }, title, { at, shows, alone }, how, of) {
  const page = await context.newPage();
  const crashes = [];
  page.on("pageerror", (error) => crashes.push(error.message));
  const inLayout = !of;
  fails(person, how, of);
  const response = await page.goto(`${SITE}${at}`, { timeout: ANSWERS_MS }).catch(() => null);
  check(`${title}: anvil answers`, response !== null);
  if (response) {
    const body = await response.text();
    check(`${title}: the answer is a page and no plain text`, isPage(response, body), `${response.status()}, ${body.length} bytes`);
    const shown = await isSeen(retry(page));
    const text = await page.locator("body").innerText();
    check(`${title}: shows the error page of BiXKU`, shown && (await page.evaluate(() => getComputedStyle(document.body).fontFamily)).includes("JetBrains Mono"), shown ? "" : JSON.stringify(text.slice(0, 120)));
    check(`${title}: tells nothing internal`, clean(body) && clean(text) && crashes.every(clean));
    check(`${title}: has the logo`, await page.getByRole("link", { name: "BiXKU anvil" }).first().isVisible());
    check(`${title}: the database failed`, outages.get(person).failed > 0, `${outages.get(person).failed} questions`);
    if (!inLayout && !alone && page.viewportSize().width === WIDE.viewport.width) check(`${title}: the sidebar stays`, await sidebar(page).isVisible());
    await shoot(page, title);
    if (shown) await comesBack(title, page, person, shows);
    await shoot(page, `${title}, back`);
  }
  recovers(person);
  await page.close();
}

// What the browser draws by itself asks for its data after the page is there.
async function loads({ person, context }, name) {
  const { at, shows, data } = PAGES[name];
  const title = `${name}, data`;
  const page = await context.newPage();
  // The layout asks for the threads too, so the failure begins when the browser asks.
  await page.route(/\/api\/(threads|recipes)(\/|$)/, (route) => {
    if (!outages.has(person)) fails(person, "refuses", data);
    return route.continue();
  }, { times: 1 });
  const answered = [];
  page.on("response", async (response) => {
    if (response.status() >= 500) answered.push(await response.text().catch(() => ""));
  });
  const response = await page.goto(`${SITE}${at}`);
  const again = page.getByRole("button", { name: "Try again" });
  const shown = await isSeen(again);
  const text = await page.locator("body").innerText();
  check(`${title}: says that it failed, with Try again`, response.status() === 200 && shown, shown ? "" : JSON.stringify(text.slice(-120)));
  check(`${title}: no answer is plain text or tells something internal`, answered.length > 0 && clean(text) && answered.every((body) => clean(body) && !body.includes("Internal Server Error")), `${answered.length} failed answers`);
  await shoot(page, title);
  recovers(person);
  // It also asks again by itself, so the button can be gone already.
  await again.click({ timeout: 2000 }).catch(() => {});
  check(`${title}: shows once the database answers`, await isSeen(page.locator(shows)));
  await page.close();
}

// The database fails in the middle of the check of a session, so nobody knows whose it is.
async function asksWho(browser, how) {
  const title = `The check of a session ${how}`;
  const person = newPerson();
  const context = await browser.newContext(WIDE);
  await context.addCookies([cookieOf(session(person))]);
  fails(person, how, /rpc\/me$/);
  const page = await context.newPage();
  // The second is the address that a dev server sends its owner to.
  const [response, opening] = await Promise.all([page.goto(`${SITE}/threads`), context.request.get(`${SITE}/api/servers/open?project=${PROJECT}`, { maxRedirects: 0 })]);
  const [body, opened] = [await response.text(), await opening.text()];
  const again = page.getByRole("link", { name: "Try again" });
  check(`${title}: shows a page and no plain text`, isPage(response, body) && clean(body) && (await again.isVisible()), response.status());
  check(`${title}: the way into a dev server shows a page too`, isPage(opening, opened) && clean(opened) && opened.includes("Try again"), opening.status());
  await shoot(page, title);
  recovers(person);
  await again.click();
  check(`${title}: Try again shows the page once the database answers`, await isSeen(page.locator("textarea")));
  await context.close();
}

// From one page to another with a click, which asks for data and not for a document.
async function moves({ person, context }) {
  const title = "A click to a page that fails";
  const page = await context.newPage();
  await page.goto(`${SITE}/threads`);
  await page.locator("textarea").first().waitFor();
  fails(person);
  await sidebar(page).getByRole("link", { name: "Machines" }).click();
  const shown = await isSeen(retry(page));
  check(`${title}: shows the error page`, shown, page.url().slice(SITE.length));
  check(`${title}: the sidebar stays`, await sidebar(page).isVisible());
  await shoot(page, title);
  if (shown) await comesBack(title, page, person, PAGES.machines.shows);
  recovers(person);
  await page.close();
}

// The two pages for when not even the root layout works. No failure of the database gets that far, so the answer is
// changed on its way to the browser. `again` is how the page offers to try again.
async function replaced({ person, context }, title, again, change) {
  const page = await context.newPage();
  await page.route(`${SITE}/threads`, async (route) => {
    fails(person);
    const response = await route.fetch();
    recovers(person);
    await route.fulfill({ response, body: change(await response.text()) });
  }, { times: 1 });
  await page.goto(`${SITE}/threads`, { waitUntil: "networkidle" });
  const button = errorPage(page).getByRole(again, { name: "Try again" });
  check(`${title}: shows the error page of BiXKU`, (await isSeen(button)) && (await page.evaluate(() => getComputedStyle(document.body).fontFamily)).includes("JetBrains Mono"));
  await shoot(page, title);
  await button.click();
  check(`${title}: Try again shows the page`, await isSeen(page.locator("textarea")));
  await page.close();
}

// The root element becomes the part that failed, which is above every other error page.
function breakRoot(body) {
  const [, failure] = /\\n([0-9a-f]+):E\{/.exec(body) ?? /"([0-9a-f]+):E\{/.exec(body) ?? [];
  const broken = body.replace('[\\"$\\",\\"html\\",null', `[\\"$\\",\\"$L${failure}\\",null`);
  check("The global error: the root of the answer was replaced", Boolean(failure) && broken !== body);
  return broken;
}

async function leadsToSignIn(browser, title, cookies) {
  const context = await browser.newContext();
  await context.addCookies(cookies);
  await Promise.all(
    Object.values(PAGES).map(async ({ at }) => {
      const response = await context.request.get(`${SITE}${at}`, { maxRedirects: 0 });
      const to = response.headers().location ?? "";
      check(`${title}: ${at} leads to the sign-in`, response.status() === 303 && new URL(to, SITE).pathname === "/sign-in", `${response.status()} ${to}`);
    }),
  );
  await context.close();
}

mkdirSync(FOLDER, { recursive: true });
execFileSync("npx", ["turbo", "run", "build", "--filter=web", "--output-logs=errors-only"], { cwd: ROOT, env: environment, stdio: ["ignore", "inherit", "inherit"] });
database.listen(DATABASE_PORT, "127.0.0.1");
await once(database, "listening");
const { next, log } = await serve();
const browser = await chromium.launch();

// Every one begins with a person of its own, so none sees the outage of another.
const as = (work, look) => async () => {
  const somebody = await signedIn(browser, look);
  await work(somebody);
  await somebody.context.close();
};
const work = [
  // What takes longest begins first: anvil waits 10 s for a database that says nothing.
  as((me) => opens(me, "threads, layout hangs", PAGES.threads, "hangs")),
  as((me) => opens(me, "threads, page hangs", PAGES.threads, "hangs", PAGES.threads.own)),
  as((me) => opens(me, "write-access, page hangs", PAGES["write-access"], "hangs", /environments_of/)),
  () => asksWho(browser, "hangs"),
  as((me) => loads(me, "thread")),
  as((me) => loads(me, "flows")),
  as((me) => loads(me, "flow")),
  ...Object.entries(PAGES).map(([name, page]) =>
    as(async (me) => {
      if (!page.alone) await opens(me, `${name}, layout`, page, "refuses");
      if (page.own) await opens(me, `${name}, page`, page, "refuses", page.own);
    }),
  ),
  ...["breaks", "cuts", "garbles"].map((how) =>
    as(async (me) => {
      await opens(me, `threads, layout ${how}`, PAGES.threads, how);
      await opens(me, `threads, page ${how}`, PAGES.threads, how, PAGES.threads.own);
    }),
  ),
  ...["refuses", "breaks", "cuts", "garbles"].map((how) => () => asksWho(browser, how)),
  as(moves),
  as((me) => replaced(me, "The global error", "button", breakRoot)),
  // The file that Next answers with when it cannot begin a page.
  as((me) => replaced(me, "The last resort", "link", () => readFileSync(path.join(WEB, ".next/server/pages/500.html"), "utf8"))),
  as(async (me) => {
    await opens(me, "threads on a phone, layout", PAGES.threads, "refuses");
    await opens(me, "threads on a phone, page", PAGES.threads, "refuses", PAGES.threads.own);
  }, PHONE),
  () => leadsToSignIn(browser, "Without a session", []),
  () => leadsToSignIn(browser, "With a session that ended", [cookieOf(session(newPerson(), -3600))]),
];
// So many at once that a small machine still draws each page in time.
const LANES = 6;
try {
  await Promise.all(Array.from({ length: LANES }, async () => {
    for (let next = work.shift(); next; next = work.shift()) await next();
  }));
} finally {
  await browser.close();
  next.kill();
  database.close();
  database.closeAllConnections();
}
if (checks.includes(false)) console.log(`The end of the log of anvil:\n${log.join("").slice(-3000)}`);
console.log(`${checks.filter(Boolean).length} of ${checks.length} passed. Screenshots in ${FOLDER}`);
process.exitCode = checks.includes(false) ? 1 : 0;
