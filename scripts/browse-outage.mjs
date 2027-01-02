// What a person sees when the database fails after their session was checked. It builds anvil and serves it on this machine
// with stand-ins for the sign-in service and the database that can fail, so it touches nothing of production and anvil has no switch for failures.
// Run it with: node scripts/browse-outage.mjs [folder for the screenshots]. See docs/e2e.md.
import { execFileSync, spawn } from "node:child_process";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as listen } from "node:net";
import { createRequire } from "node:module";
import path from "node:path";
import { text as readText } from "node:stream/consumers";

// Playwright is a tool of the machine, found through NODE_PATH or PLAYWRIGHT, and not a dependency of anvil.
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? "playwright");

const FOLDER = process.argv[2] ?? "artifacts/outage";
const ROOT = path.join(import.meta.dirname, "..");
const WEB = path.join(ROOT, "apps/web");
const SIGN_IN_PORT = 54399;
const SIGN_IN = `http://127.0.0.1:${SIGN_IN_PORT}`;
const DATABASE_PORT = 54398;
const SITE_PORT = 3199;
const SITE = `http://localhost:${SITE_PORT}`;
const KEYS_PORT = 54397;
const POOL = "us-east-1_StandIn01";
const ISSUER = `https://cognito-idp.us-east-1.amazonaws.com/${POOL}`;
const CLIENT = "stand-in-client";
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

// The stand-ins: the sign-in service, and as much of the database as the pages ask for.
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const coded = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

// The address of a person is made from their id, so that the stand-in keeps nobody.
function session(person, lasts = 3600) {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: ISSUER, sub: person, username: person, client_id: CLIENT, token_use: "access", auth_time: now, iat: now, exp: now + lasts, jti: randomUUID(), origin_jti: randomUUID() };
  const body = `${coded({ alg: "RS256", kid: "stand-in" })}.${coded(claims)}`;
  return { AccessToken: `${body}.${sign("sha256", Buffer.from(body), privateKey).toString("base64url")}`, RefreshToken: randomUUID() };
}
const cookiesOf = ({ AccessToken, RefreshToken }) =>
  Object.entries({ "__Host-anvil-access": AccessToken, "__Host-anvil-renewal": RefreshToken }).map(([name, value]) => ({ name, value, url: "https://localhost", secure: true }));

const costs = { on_hours: 0, time_usd: 0, address_usd: 0, disk_usd: 0 };
// The rows for the first of these that is in the words of a question, and none for any other.
const value = (answer) => [{ answer }];
const month = { machines: [], page: 0, total: { ...costs, machines: 0 }, askers: [], uses: [], claude: [], models: [], files: { bytes: 0, usd: 0 }, notices: [], since: null, environments: { builds: 0, hours: 0 }, servers: { starts: 0, hours: 0, cpu_hours: 0, builds: 0, build_hours: 0 } };
/** @type {[RegExp, object[]][]} */
const rowsOf = [
  [/claim_sign_in_attempt/, value(true)],
  [/select is_test, github_login, email from people/, [{ is_test: true, github_login: null, email: "somebody@anvil.test" }]],
  [/threads_mark|runs_mark/, value("1")],
  [/new_machine_seconds/, value(60)],
  [/list_plans/, value({ plans: [], page: 0, total: 0, every: 0, archived: 0, since: null, states: {}, projects: [], authors: [] })],
  [/machines_of_month/, value(month)],
  [/accounts_of/, value({ accounts: [], free_models: [] })],
  [/public\.look\(/, value({})],
  [/public\.\w+\(/, value([])],
  [/from dev_server_switch/, [{ is_on: true }]],
  [/select notice_email from people/, [{ notice_email: null }]],
  [/select is_admin from people/, [{ is_admin: false }]],
  [/from machines m join threads/, [{ thread_id: THREAD, thread: { title: "Example" } }]],
  [/^\s*select id, name, repository, deliver_to_default, agent, model, effort, fast from projects/, [{ id: PROJECT, name: "example", repository: "example/example", deliver_to_default: false, agent: null, model: null, effort: null, fast: null }]],
];

// Everything that is asked once it is known whose session it is.
const AFTER_SESSION = /^(?!\s*select is_test, github_login, email from people)/;
// How the database fails for a person, and which questions do. Each person has their own, so the checks run side by side.
const outages = new Map();
const PERSON = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-9999-[0-9a-f]{12}/;
const newPerson = () => randomUUID().replace(/-[0-9a-f]{4}-(?=[0-9a-f]{12}$)/, "-9999-");

// What anvil asks of Cognito, by the name of the question.
const answers = {
  ListUserPoolClients: () => ({ UserPoolClients: ["code", "passkey", "server"].map((name) => ({ ClientName: name, ClientId: name === "code" ? CLIENT : name })) }),
  DescribeUserPoolClient: () => ({ UserPoolClient: { ClientSecret: "stand-in-secret" } }),
  AdminGetUser: ({ Username }) => ({ Username: /** @type {RegExpExecArray} */ (PERSON.exec(Username))[0], UserAttributes: [{ Name: "email", Value: `${/** @type {RegExpExecArray} */ (PERSON.exec(Username))[0]}@anvil.test` }] }),
  InitiateAuth: ({ AuthFlow }) => AuthFlow === "USER_AUTH" && { ChallengeName: "EMAIL_OTP", Session: "stand-in" },
  RespondToAuthChallenge: ({ ChallengeResponses }) => ({ AuthenticationResult: session(ChallengeResponses.USERNAME) }),
  ListWebAuthnCredentials: () => ({ Credentials: [] }),
};
const signIn = createServer(async (request, response) => {
  const body = await readText(request);
  // Other services of AWS are asked here too, such as the metric of a failure, and get no answer that counts.
  const [service, question] = (/** @type {string | undefined} */ (request.headers["x-amz-target"]) ?? "").split(".");
  const answer = service === "AWSCognitoIdentityProviderService" && answers[question](JSON.parse(body));
  // A session that ended cannot be renewed here.
  response.writeHead(answer ? 200 : 400, { "Content-Type": "application/x-amz-json-1.1" }).end(JSON.stringify(answer || { __type: "NotAuthorizedException", message: "Refresh Token has been revoked" }));
});
const keys = createServer((_, response) =>
  response.end(JSON.stringify({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "stand-in", alg: "RS256", use: "sig" }] })),
);
// The keys of Cognito are only ever asked at its own address, so that one question is led here.
const LEADS_KEYS_HERE = `import http from "node:http"; import https from "node:https"; import { syncBuiltinESMExports } from "node:module";
const ask = https.request;
https.request = (address, ...rest) => String(address).startsWith("${ISSUER}/") ? http.request("http://127.0.0.1:${KEYS_PORT}", ...rest) : ask(address, ...rest);
syncBuiltinESMExports();`;

// As much of the protocol of Postgres as one question at a time needs: a letter, the length, and the rest.
const text = (value) => Buffer.concat([Buffer.from(String(value)), Buffer.from([0])]);
const number = (value, bytes) => {
  const buffer = Buffer.alloc(bytes);
  buffer.writeIntBE(value, 0, bytes);
  return buffer;
};
const message = (letter, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from(letter), number(body.length + 4, 4), body]);
};
const IDLE = message("Z", Buffer.from("I"));
// The numbers that Postgres has for the types.
const typeOf = (value) => (typeof value === "boolean" ? 16 : typeof value === "number" ? 23 : typeof value === "string" ? 25 : 114);
const written = (value) => (typeof value === "string" ? value : typeof value === "boolean" ? (value ? "t" : "f") : JSON.stringify(value));

function table(rows) {
  const names = Object.keys(rows[0] ?? { answer: null });
  const columns = names.map((name) => Buffer.concat([text(name), number(0, 4), number(0, 2), number(rows[0] ? typeOf(rows[0][name]) : 25, 4), number(-1, 2), number(-1, 4), number(0, 2)]));
  const cells = (row) => names.map((name) => (row[name] === null ? number(-1, 4) : Buffer.concat([number(Buffer.byteLength(written(row[name])), 4), Buffer.from(written(row[name]))])));
  return [message("T", number(names.length, 2), ...columns), ...rows.map((row) => message("D", number(names.length, 2), ...cells(row))), message("C", text(`SELECT ${rows.length}`))];
}

// A question names the person among its values.
const database = listen((socket) => {
  let waiting = Buffer.alloc(0);
  let isNew = true;
  let asked = "";
  let values = "";
  socket.on("error", () => {});
  socket.on("data", (data) => {
    waiting = Buffer.concat([waiting, data]);
    for (;;) {
      const start = isNew ? 0 : 1;
      if (waiting.length < start + 4) return;
      const end = start + waiting.readInt32BE(start);
      if (waiting.length < end) return;
      const [letter, body] = [isNew ? "" : String.fromCharCode(waiting[0]), waiting.subarray(start + 4, end)];
      waiting = waiting.subarray(end);
      if (isNew) socket.write(Buffer.concat([message("R", number(0, 4)), IDLE]));
      isNew = false;
      if (letter === "P") asked = body.toString().split("\0")[1];
      if (letter === "B") values = body.toString();
      if (letter === "S") reply([message("1"), message("2")]);
      // One without values comes in one piece.
      if (letter === "Q") [asked, values] = [body.toString(), ""];
      if (letter === "Q") reply([]);
      if (letter === "X") socket.end();
    }
  });
  function reply(begun) {
    const outage = outages.get(PERSON.exec(values)?.[0]);
    if (outage?.of.test(asked)) {
      outage.failed += 1;
      if (outage.how === "breaks") return socket.destroy();
      if (outage.how === "hangs") return undefined;
      // The answer begins well and its rest is lost.
      if (outage.how === "cuts") return socket.write(Buffer.concat([...begun, ...table([{ answer: INTERNAL }]).slice(0, 1)]), () => socket.destroy());
      // What stands before the database answers in its place.
      if (outage.how === "garbles") return socket.end(`<h1>${INTERNAL}</h1>`);
      return socket.write(Buffer.concat([message("E", Buffer.from("SFATAL\0C57P03\0"), text(`M${INTERNAL}`), text(`D${INTERNAL}`), Buffer.from([0])), IDLE]));
    }
    const rows = rowsOf.find(([words]) => words.test(asked))?.[1] ?? [];
    return socket.write(Buffer.concat([...begun, ...table(rows), IDLE]));
  }
});

// Nothing of this machine reaches the copy, so that it cannot know the real database or any other service.
const environment = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR ?? "/tmp",
  NEXT_TELEMETRY_DISABLED: "1",
  TURBO_TELEMETRY_DISABLED: "1",
  NEXT_PUBLIC_COGNITO_POOL: POOL,
  AWS_ENDPOINT_URL: SIGN_IN,
  AWS_ACCESS_KEY_ID: "stand-in",
  AWS_SECRET_ACCESS_KEY: "stand-in-secret",
  DATABASE_URL: `postgresql://anvil:stand-in-secret@127.0.0.1:${DATABASE_PORT}/anvil`,
};

async function serve() {
  const next = spawn("node", [path.join(ROOT, "node_modules/next/dist/bin/next"), "start", "--port", String(SITE_PORT)], {
    cwd: WEB,
    env: { ...environment, NODE_ENV: "production", NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(LEADS_KEYS_HERE)}` },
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
  plan: { at: `/plans/${THREAD}`, shows: "h2:has-text('Page not found')", own: /from threads t\s+left join clients/ },
  mockups: { at: "/mockups", shows: "h1:has-text('Mockups')", own: /from mockups m/ },
  machines: { at: "/machines", shows: "h1:has-text('Machines')", own: /machines_of_month/ },
  desktop: { at: `/machines/${MACHINE}/desktop`, shows: "h1:has-text('Desktop: Example')", own: /from machines m join threads/ },
  settings: { at: "/settings", shows: "h1:has-text('General')", own: /select notice_email from people/ },
  "write-access": { at: "/settings/write", shows: "h1:has-text('Projects and write access')", own: /from repository_write_grants/ },
  secrets: { at: "/settings/secrets", shows: "h1:has-text('Secrets')", own: /from secrets s/ },
  servers: { at: "/settings/servers", shows: "h1:has-text('Dev servers')", own: /dev_servers_of/ },
  flows: { at: "/flows", shows: "h2:has-text('No runs yet')", data: /runs_mark|from recipe_runs r/ },
  flow: { at: `/flows/run_${"0".repeat(32)}`, shows: "h2:has-text('There is no flow here')", data: /from recipe_runs r/ },
  thread: { at: `/threads/${THREAD}`, shows: "h2:has-text('There is no thread here')", data: /view_mark\(t\)/ },
  // It has a layout of its own, which asks the database nothing.
  passkeys: { at: "/passkey", shows: "h1:has-text('Your passkeys')", alone: true },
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
  const codeForm = page.locator("form").filter({ has: page.getByRole("button", { name: "Email me a code" }) });
  await codeForm.getByLabel("Email").fill(`${person}@anvil.test`);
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
    const until = Date.now() + ANSWERS_MS;
    while (outages.get(person).failed === before && Date.now() < until) await page.waitForTimeout(50);
    check(`${title}: Try again asks the database`, outages.get(person).failed > before);
    check(`${title}: Try again during the failure keeps the error page`, await isSeen(retry(page)));
  }
  recovers(person);
  await retry(page).click();
  check(`${title}: Try again shows the page once the database answers`, (await isSeen(page.locator(shows))) && (await errorPage(page).count()) === 0);
}

/**
 * @param {{ person: string, context: any }} somebody
 * @param {string} title
 * @param {{ at: string, shows: string, alone?: boolean }} place
 * @param {string} how
 * @param {RegExp} [of]
 */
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
  await context.addCookies(cookiesOf(session(person)));
  fails(person, how, /select is_test, github_login, email from people/);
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
signIn.listen(SIGN_IN_PORT, "127.0.0.1");
keys.listen(KEYS_PORT, "127.0.0.1");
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
// A question without an answer keeps one of the two connections of the website for 10 s, so nobody else can ask meanwhile.
const silences = [
  as((me) => opens(me, "threads, layout hangs", PAGES.threads, "hangs")),
  as((me) => opens(me, "threads, page hangs", PAGES.threads, "hangs", PAGES.threads.own)),
  as((me) => opens(me, "write-access, page hangs", PAGES["write-access"], "hangs", /environments_of/)),
  () => asksWho(browser, "hangs"),
];
const work = [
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
  () => leadsToSignIn(browser, "With a session that ended", cookiesOf(session(newPerson(), -3600))),
];
// So many at once that a small machine still draws each page in time.
const LANES = 6;
try {
  for (const silence of silences) await silence();
  await Promise.all(Array.from({ length: LANES }, async () => {
    for (let next = work.shift(); next; next = work.shift()) await next();
  }));
} finally {
  await browser.close();
  next.kill();
  signIn.close();
  signIn.closeAllConnections();
  keys.close();
  keys.closeAllConnections();
  // Its connections ended with anvil.
  database.close();
}
if (checks.includes(false)) console.log(`The end of the log of anvil:\n${log.join("").slice(-3000)}`);
console.log(`${checks.filter(Boolean).length} of ${checks.length} passed. Screenshots in ${FOLDER}`);
process.exitCode = checks.includes(false) ? 1 : 0;
