// Signs in with Cognito as a person does, in a real browser, without touching production: the user pool anvil-rehearsal,
// a database of this machine and a copy of anvil that it serves. The workflow Sign-in runs it, and docs/e2e.md says how.
// Run it with: node scripts/sign-in.mjs [folder for the screenshots]. BROWSER=no leaves out what needs a browser.
import { execFileSync, spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as ask } from "node:http";
import { createServer as createSafeServer } from "node:https";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { buffer } from "node:stream/consumers";
import { pathToFileURL } from "node:url";
import { mcpAnswer, newToken, pause, sql } from "./production.mjs";

const FOLDER = process.argv[2] ?? "artifacts/sign-in";
const ROOT = path.join(import.meta.dirname, "..");
const POOL = process.env.NEXT_PUBLIC_COGNITO_POOL;
const ORIGIN = "https://anvil.bixku.dev";
const [SITE_PORT, MCP_PORT, SAFE_PORT, LAMBDA_PORT] = [3199, 3201, 3443, 3202];
const SITE = `http://127.0.0.1:${SITE_PORT}`;
const CODES = "/anvil/rehearsal-codes";
const TEST_PEOPLE = ["e2e@anvil.bixku.dev", "e2e-2@anvil.bixku.dev"];
const WIDE = { viewport: { width: 1440, height: 900 }, colorScheme: "light" };
const PHONE = { viewport: { width: 390, height: 844 }, colorScheme: "dark" };

const checks = [];
function check(name, passed, found = "") {
  checks.push(passed);
  console.log(`${passed ? "Passed" : "FAILED"}: ${name}${found === "" ? "" : ` (${found})`}`);
}

const aws = (...args) => execFileSync("aws", ["--region", "us-east-1", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const ofPool = (action, name, ...args) => aws("cognito-idp", action, "--user-pool-id", POOL, "--username", name, ...args);

function removeUser(name) {
  try {
    ofPool("admin-delete-user", name);
  } catch (error) {
    if (!String(/** @type {{ stderr: string }} */ (error).stderr).includes("UserNotFoundException")) throw error;
  }
}

// As the import makes the people that the database knows: with their id as the name.
function addUser(id, email) {
  removeUser(email);
  const attributes = [`Name=email,Value=${email}`, "Name=email_verified,Value=true"];
  ofPool("admin-create-user", id, "--message-action", "SUPPRESS", "--user-attributes", ...attributes);
}

function addPerson() {
  const person = { id: randomUUID(), email: `sign-in-${randomUUID().slice(0, 8)}@anvil.test` };
  sql(
    "insert into public.people (user_id, email) values (:'id', :'email');",
    person,
  );
  addUser(person.id, person.email);
  return person;
}

async function codeFor(id) {
  for (let tries = 0; tries < 40; tries += 1) {
    try {
      const code = aws("ssm", "get-parameter", "--name", `${CODES}/${id}`, "--with-decryption", "--query", "Parameter.Value", "--output", "text");
      aws("ssm", "delete-parameter", "--name", `${CODES}/${id}`);
      return code;
    } catch {
      await pause(250);
    }
  }
  throw new Error("No code arrived");
}

// The tools of bots, as the backend on AWS answers them.
async function serveMcp(folder) {
  const { build } = createRequire(path.join(ROOT, "apps/backend/package.json"))("esbuild");
  const outfile = path.join(folder, "mcp.mjs");
  await build({
    entryPoints: [path.join(ROOT, "apps/backend/src/mcp.ts")],
    outfile,
    bundle: true,
    mainFields: ["module", "main"],
    platform: "node",
    target: "node22",
    format: "esm",
    conditions: ["react-server", "module"],
    logLevel: "error",
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  const { onMcp } = await import(pathToFileURL(outfile).href);
  const server = createServer(async (incoming, outgoing) => {
    const body = ["GET", "HEAD"].includes(/** @type {string} */ (incoming.method)) ? undefined : await buffer(incoming);
    const response = await onMcp(new Request(`http://127.0.0.1:${MCP_PORT}${incoming.url}`, { method: incoming.method, headers: /** @type {Record<string, string>} */ (incoming.headers), body }));
    outgoing.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()));
  });
  await /** @type {Promise<void>} */ (new Promise((resolve) => server.listen(MCP_PORT, "127.0.0.1", resolve)));
  return server;
}

// In place of the publisher, which the website calls as a function of AWS. The code of a sign-in says who GitHub would find.
const gitHubCode = (user) => Buffer.from(JSON.stringify(user)).toString("base64url");
const gitHubNumber = () => Number.parseInt(randomBytes(5).toString("hex"), 16);

// Who the browser is on GitHub, whose page for the sign-in is here too.
let gitHubFinds;

async function servePublisher() {
  const answers = {
    "sign-in-client": () => ({ clientId: "rehearsal" }),
    "exchange-code": ({ code }) => ({ ...JSON.parse(Buffer.from(code, "base64url").toString()), sealed: "rehearsal" }),
    "keep-tokens": () => null,
  };
  const server = createServer(async (incoming, outgoing) => {
    const wanted = JSON.parse((await buffer(incoming)).toString());
    const answer = answers[wanted.action];
    outgoing.writeHead(200, { "Content-Type": "application/json" });
    outgoing.end(JSON.stringify(answer ? { ok: true, result: answer(wanted) } : { ok: false, code: "internal", message: `No ${wanted.action} here` }));
  });
  await /** @type {Promise<void>} */ (new Promise((resolve) => server.listen(LAMBDA_PORT, "127.0.0.1", resolve)));
  return server;
}

async function serveSite() {
  const next = spawn("node", [path.join(ROOT, "node_modules/next/dist/bin/next"), "start", "--hostname", "127.0.0.1", "--port", String(SITE_PORT)], {
    cwd: path.join(ROOT, "apps/web"),
    env: { ...process.env, NODE_ENV: "production" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const log = [];
  for (const stream of [next.stdout, next.stderr]) stream.on("data", (text) => log.push(String(text)));
  for (let tries = 0; tries < 120 && next.exitCode === null; tries += 1) {
    if (await fetch(`${SITE}/sign-in`).then(({ ok }) => ok, () => false)) return { next, log };
    await pause(250);
  }
  next.kill();
  throw new Error(`anvil did not start:\n${log.join("").slice(-2000)}`);
}

// Passkeys only work at the address of anvil with HTTPS. The browser is told that it is here, and GitHub too.
async function serveSafely(folder) {
  const [key, cert] = ["key.pem", "cert.pem"].map((name) => path.join(folder, name));
  const names = ["-subj", "/CN=anvil.bixku.dev", "-addext", "subjectAltName=DNS:anvil.bixku.dev"];
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-keyout", key, "-out", cert, ...names], { stdio: "ignore" });
  const publicKey = execFileSync("sh", ["-c", `openssl x509 -in "${cert}" -pubkey -noout | openssl pkey -pubin -outform der`]);
  const server = createSafeServer({ key: readFileSync(key), cert: readFileSync(cert) }, (incoming, outgoing) => {
    if (incoming.headers.host === "github.com") {
      const asked = new URL(/** @type {string} */ (incoming.url), "https://github.com").searchParams;
      const back = new URLSearchParams({ code: gitHubCode(gitHubFinds), state: /** @type {string} */ (asked.get("state")) });
      return outgoing.writeHead(302, { Location: `${asked.get("redirect_uri")}?${back}` }).end();
    }
    const headers = { ...incoming.headers, "x-forwarded-proto": "https", "x-forwarded-host": incoming.headers.host };
    const passed = ask(`${SITE}${incoming.url}`, { method: incoming.method, headers }, (answer) => {
      outgoing.writeHead(/** @type {number} */ (answer.statusCode), answer.rawHeaders);
      answer.pipe(outgoing);
    });
    passed.on("error", () => outgoing.destroy());
    incoming.pipe(passed);
  });
  await /** @type {Promise<void>} */ (new Promise((resolve) => server.listen(SAFE_PORT, "127.0.0.1", resolve)));
  return { server, key: createHash("sha256").update(publicKey).digest("base64") };
}

const cookiesOf = (response) => response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; ");

async function checkTestPeople() {
  const secret = aws("secretsmanager", "get-secret-value", "--secret-id", "anvil/e2e-token", "--query", "SecretString", "--output", "text");
  const signIn = (person, token) => fetch(`${SITE}/api/e2e/session?person=${person}`, { method: "POST", headers: { Authorization: `Bearer ${token}` } });
  const [first, second, refused, ...others] = await Promise.all([signIn(1, secret), signIn(2, secret), signIn(1, "wrong"), ...Array.from({ length: 4 }, () => signIn(1, secret))]);
  check("Both test people get a session with the e2e token", first.ok && second.ok, `${first.status}, ${second.status}`);
  check("Another token gets none", refused.status === 401, String(refused.status));
  check("Four more sign-ins at the same moment all work", others.every(({ ok }) => ok), others.map(({ status }) => status).join(", "));
  const session = cookiesOf(first);
  const open = (at, cookie) => fetch(`${SITE}${at}`, { headers: { cookie }, redirect: "manual" });
  const [known, page, unknown] = await Promise.all([open("/api/session", session), open("/passkey", session), open("/passkey", "")]);
  check("The session of the e2e account opens anvil", known.ok && page.ok && (await page.text()).includes(TEST_PEOPLE[0]), `${known.status}, ${page.status}`);
  check("Without a session the same page leads to the sign-in", unknown.status === 303 && unknown.headers.get("location")?.endsWith("/sign-in"), String(unknown.status));

  const changed = (claims) =>
    session.replace(/(__Host-anvil-access=[^.]+\.)([^.]+)/, (_, head, body) => {
      const token = { ...JSON.parse(Buffer.from(body, "base64url").toString()), ...claims };
      return head + Buffer.from(JSON.stringify(token)).toString("base64url");
    });
  const now = Math.floor(Date.now() / 1000);
  const [renewed, forged] = await Promise.all([open("/api/session", changed({ exp: now - 60 })), open("/api/session", changed({ username: randomUUID() }))]);
  check("A session whose token ended is renewed", renewed.ok && /__Host-anvil-access=ey/.test(cookiesOf(renewed)), String(renewed.status));
  check("A token that somebody changed opens nothing", !forged.ok, String(forged.status));

  const left = await fetch(`${SITE}/api/session`, { method: "DELETE", headers: { cookie: session, origin: ORIGIN } });
  const replayed = await open("/api/session", changed({ exp: now - 60 }));
  check("A session that was signed out cannot be renewed", left.ok && !replayed.ok, `${left.status}, ${replayed.status}`);
}

// What GitHub says about somebody, and who they are in anvil after it.
async function checkGitHub() {
  const signIn = async (user, changed = "") => {
    const begun = await fetch(`${SITE}/api/github/sign-in`, { redirect: "manual" });
    const state = new URL(/** @type {string} */ (begun.headers.get("location"))).searchParams.get("state");
    const query = new URLSearchParams({ code: gitHubCode(user), state: state + changed });
    const back = await fetch(`${SITE}/api/github/callback?${query}`, { headers: { cookie: cookiesOf(begun) }, redirect: "manual" });
    const session = cookiesOf(back);
    const opened = await fetch(`${SITE}/api/session`, { headers: { cookie: session }, redirect: "manual" });
    const token = session.match(/__Host-anvil-access=[^.]+\.([^.]+)/)?.[1];
    return { to: back.headers.get("location") ?? "", opened: opened.ok, id: token && JSON.parse(Buffer.from(token, "base64url").toString()).username };
  };
  const peopleWith = (emails) => Number(sql("select count(*) from public.people where email = any(string_to_array(:'emails', ','));", { emails: emails.join(",") }));
  const gitHubOf = (id) => sql("select github_id from public.people where user_id = :'id';", { id });
  const newcomer = `github-${randomUUID().slice(0, 8)}@anvil.test`;
  const person = addPerson();
  try {
    const [id, other] = [gitHubNumber(), `other-${person.email}`];
    const linked = await signIn({ id, login: "known", emails: [other, person.email] });
    check("GitHub with the verified address of a person signs in that person", linked.opened && linked.id === person.id && linked.to.endsWith("/passkey") && gitHubOf(person.id) === String(id), linked.to);
    check("Nobody is made for it", peopleWith([other, person.email]) === 1);
    const again = await signIn({ id, login: "renamed", emails: null });
    check("The next time their number on GitHub is enough", again.opened && again.id === person.id);

    const unknown = gitHubNumber();
    const hidden = await signIn({ id: unknown, login: "hidden", emails: null });
    const none = await signIn({ id: unknown, login: "hidden", emails: [] });
    const made = sql("select count(*) from public.people where github_id = :'id';", { id: unknown });
    check("Without a verified address nobody is made or signed in", [hidden, none].every(({ to, opened }) => !opened && to.endsWith("?github=no-email")) && made === "0", hidden.to);
    const forged = await signIn({ id, login: "known", emails: [person.email] }, "x");
    check("An answer that this browser did not ask for signs in nobody", !forged.opened && forged.to.endsWith("?github=failed"), forged.to);

    const first = await signIn({ id: unknown, login: "new", emails: [newcomer] });
    const second = await signIn({ id: unknown, login: "new", emails: [newcomer] });
    check("Somebody new is made once, with their address", first.opened && first.id === second.id && first.id !== person.id && peopleWith([newcomer]) === 1);
  } finally {
    removeUser(person.id);
    removeUser(newcomer);
  }
}

// CloudFront sends this address to the backend, so the website has no part in it.
const listProjects = (as) =>
  fetch(`http://127.0.0.1:${MCP_PORT}/api/mcp`, {
    method: "POST",
    headers: { ...(as && { Authorization: `Bearer ${as}` }), "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_projects", arguments: {} } }),
  });

const projectsIn = async (response) => JSON.parse(mcpAnswer(await response.text()).result?.content?.[0]?.text ?? "{}").projects?.map(({ project }) => project).join(", ");

// After the test person signed in, which gives them the project anvil.
async function checkBot() {
  const { token, hash, hint } = newToken();
  sql(
    `with bot as (
       insert into public.clients (owner_id, name, is_test) select user_id, :'bot', true from public.people where email = :'e2e' returning id, owner_id
     )
     insert into public.client_tokens (client_id, owner_id, token_hash, hint, expires_at)
     select id, owner_id, :'hash', :'hint', now() + interval '1 hour' from bot;`,
    { e2e: TEST_PEOPLE[0], bot: `sign-in-${hash.slice(0, 8)}`, hash, hint },
  );
  const [known, unknown] = await Promise.all([listProjects(token), listProjects()]);
  const projects = await projectsIn(known);
  check("A bot token gets an answer from MCP, with the project of its person", known.ok && projects === "anvil", `${known.status}, ${projects}`);
  check("MCP refuses who has no token", unknown.status === 401, String(unknown.status));
}

async function checkBrowser(key) {
  const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? "playwright");
  const browser = await chromium.launch({ args: [`--host-resolver-rules=MAP anvil.bixku.dev:443 127.0.0.1:${SAFE_PORT},MAP github.com:443 127.0.0.1:${SAFE_PORT}`, `--ignore-certificate-errors-spki-list=${key}`] });
  const person = addPerson();
  try {
    const context = await browser.newContext(WIDE);
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    page.on("pageerror", (error) => console.log(`The page failed: ${error.message}`));
    const picture = (name) => page.screenshot({ path: path.join(FOLDER, `${name}.png`) });
    const sees = (text) => page.getByText(text).first().waitFor().then(() => true, () => false);
    const arrives = (at) => page.waitForURL(`${ORIGIN}${at}`).then(() => true, () => false);
    const press = (name) => page.getByRole("button", { name }).click();

    // A passkey of this browser, that says yes by itself.
    const device = await context.newCDPSession(page);
    await device.send("WebAuthn.enable");
    const options = { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true };
    const { authenticatorId } = await device.send("WebAuthn.addVirtualAuthenticator", { options });
    // A password manager keeps the passkeys from before Cognito, for the same address and person. Cognito does not know them.
    const addEarlier = async (to, holder, owner = person.id) => {
      const privateKey = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "der" }).toString("base64");
      const credential = { credentialId: randomBytes(32).toString("base64"), isResidentCredential: true, rpId: "anvil.bixku.dev", privateKey, userHandle: Buffer.from(owner).toString("base64"), signCount: 9 };
      await to.send("WebAuthn.addCredential", { authenticatorId: holder, credential });
      return credential.credentialId;
    };
    const used = [];
    device.on("WebAuthn.credentialAsserted", ({ credential }) => used.push(credential.credentialId));
    const earlier = [await addEarlier(device, authenticatorId)];

    await page.goto(`${ORIGIN}/threads`);
    check("Who has no session gets the sign-in", await arrives("/sign-in"));
    await picture("1-sign-in");
    const codeForm = page.locator("form").filter({ has: page.getByRole("button", { name: "Email me a code" }) });
    await codeForm.getByLabel("Email").fill(person.email);
    await press("Email me a code");
    const asked = await sees("a code is on its way");
    await picture("2-code");
    const code = await codeFor(person.id);
    await page.getByLabel("Code").fill(code.replace(/\d/g, (digit) => String((Number(digit) + 1) % 10)));
    await press("Continue");
    check("A wrong code is refused", asked && (await sees("That code did not work")));
    await page.getByLabel("Code").fill(code);
    await press("Continue");
    check("The code from the email signs in", await arrives("/passkey"));
    await page.goto(`${ORIGIN}/threads`);
    check("A code alone only opens the page for a passkey", await arrives("/passkey"));

    await press("Create passkey");
    check("A passkey is made", await sees("Passkey saved"));
    await picture("3-passkey-saved");
    // One is older than the new one and the other was added after it, so that the order does not help.
    earlier.push(await addEarlier(device, authenticatorId, randomUUID()));
    const { credentials } = await device.send("WebAuthn.getCredentials", { authenticatorId });
    const created = credentials.map(({ credentialId }) => credentialId).filter((id) => !earlier.includes(id));
    check("The authenticator has the new passkey and two earlier ones for the same address", credentials.length === 3 && created.length === 1, `${credentials.length}`);
    await press("Sign in with passkey");
    check("The new passkey opens anvil", await arrives("/threads"), new URL(page.url()).pathname);
    await page.getByRole("textbox").first().waitFor();
    await picture("4-signed-in");
    const kept = await context.cookies(ORIGIN);
    check("No page can read the session", kept.filter(({ name }) => name.startsWith("__Host-")).every(({ httpOnly, secure }) => httpOnly && secure) && !(await page.evaluate(() => document.cookie)).includes("__Host-"));

    // CloudFront sends the first address to the backend. GitHub answers by itself, as it does for who allowed anvil before.
    await context.route("https://anvil.bixku.dev/api/github/ready", (route) => route.fulfill({ json: { ready: true } }));
    gitHubFinds = { id: gitHubNumber(), login: "octo-rehearsal", emails: [person.email] };
    const elsewhere = await context.newPage();
    await context.clearCookies({ name: /^__Host-/ });
    await elsewhere.goto(`${ORIGIN}/sign-in?github=no-email`);
    const gitHub = elsewhere.getByRole("link", { name: "Continue with GitHub" });
    await gitHub.waitFor();
    await elsewhere.screenshot({ path: path.join(FOLDER, "10-github.png") });
    await gitHub.click();
    await elsewhere.waitForURL(`${ORIGIN}/passkey`).catch(() => {});
    const same = await elsewhere.getByText("@octo-rehearsal").waitFor().then(() => true, () => false);
    check("The button of GitHub leads to the same person, who keeps their passkey", same && (await elsewhere.getByRole("button", { name: /^Remove / }).count()) === 1, new URL(elsewhere.url()).pathname);
    await elsewhere.screenshot({ path: path.join(FOLDER, "11-after-github.png") });
    await elsewhere.close();

    await page.goto(`${ORIGIN}/settings/tokens`);
    await press("Add bot");
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Bot name").fill("helper");
    await dialog.getByRole("button", { name: "Add bot" }).click();
    await page.getByRole("button", { name: "Issue token" }).click();
    await dialog.getByRole("button", { name: "Confirm with passkey" }).click();
    const issued = await dialog.locator("code").innerText();
    const theirs = await listProjects(issued);
    const projects = await projectsIn(theirs);
    check("The passkey confirms a token for a bot, which works", theirs.ok, String(theirs.status));
    check("That bot sees nothing of the other person", projects === "", projects);
    await page.goto(`${ORIGIN}/passkey`);
    await picture("5-passkeys");
    const first = await sees("Added");
    await page.goto(`${ORIGIN}/settings`);
    await press("Sign out");
    check("Signing out leads to the sign-in", first && (await arrives("/sign-in")));
    await page.goto(`${ORIGIN}/threads`);
    check("Nothing opens after that", await arrives("/sign-in"));
    const email = page.locator("input[name=passkey-email]");
    await page.waitForFunction((wanted) => /** @type {HTMLInputElement | null} */ (document.querySelector("input[name=passkey-email]"))?.value === wanted, person.email).catch(() => {});
    check("The sign-in remembers the address", (await email.inputValue()) === person.email);
    await picture("6-sign-in-again");

    await email.fill("nobody@anvil.test");
    await press("Sign in with passkey");
    const noPasskey = page.getByText("No passkey was used");
    check("An address that nobody has gets no passkey to choose", await noPasskey.waitFor({ timeout: 70_000 }).then(() => true, () => false));
    await email.fill(person.email);
    await press("Sign in with passkey");
    check("The passkey signs in from the sign-in page", await arrives("/threads"), new URL(page.url()).pathname);

    check("Each time the new passkey was used, and never an earlier one", used.length >= 3 && used.every((id) => id === created[0]), `${used.length} times`);

    // The address that the browser remembers is enough: nothing is typed.
    await context.clearCookies({ name: /^__Host-/ });
    await page.goto(`${ORIGIN}/sign-in`);
    await page.getByRole("button", { name: "Sign in with passkey" }).click();
    check("A passkey signs in without typing anything", (await arrives("/threads")) && used.at(-1) === created[0]);

    // The password manager loses the passkey, and Cognito still has it. A code and a new passkey are all that it takes.
    const signOut = async () => {
      await page.goto(`${ORIGIN}/settings`);
      await press("Sign out");
      await page.waitForURL(`${ORIGIN}/sign-in`);
    };
    const signInWithCode = async () => {
      await codeForm.getByLabel("Email").fill(person.email);
      await press("Email me a code");
      await page.getByLabel("Code").fill(await codeFor(person.id));
      await press("Continue");
      return arrives("/passkey");
    };
    await signOut();
    await device.send("WebAuthn.removeCredential", { authenticatorId, credentialId: created[0] });
    const again = await signInWithCode();
    await press("Create passkey");
    const saved = await sees("Passkey saved");
    await press("Sign in with passkey");
    check("Who deleted the passkey only in the manager makes another one and signs in", again && saved && (await arrives("/threads")) && !earlier.includes(used.at(-1)) && used.at(-1) !== created[0]);

    // Both are removed here, and the page with none works and makes one again.
    await page.goto(`${ORIGIN}/passkey`);
    const remove = page.getByRole("button", { name: /^Remove / });
    await remove.first().waitFor();
    const before = await remove.count();
    for (let left = before; left > 0; left -= 1) {
      await remove.first().click();
      await page.waitForFunction((wanted) => document.querySelectorAll("button[aria-label^='Remove ']").length === wanted, left - 1);
    }
    await page.reload();
    check("Every passkey can be removed, and the page without any opens", before === 2 && (await sees("You have no passkeys yet")), `${before} removed`);
    await picture("9-no-passkeys");
    await press("Create passkey");
    check("A passkey is made again from there", await sees("Passkey saved"));

    // A copy of the cookies outlives the sign-out, as in an app that was added from the browser.
    const copy = await context.cookies(ORIGIN);
    await page.goto(`${ORIGIN}/passkey`);
    await page.getByRole("button", { name: "Create passkey" }).waitFor();
    const ended = await (await browser.newContext(WIDE)).newPage();
    await ended.context().addCookies(copy);
    await ended.goto(`${ORIGIN}/passkey`);
    await ended.getByRole("button", { name: "Create passkey" }).waitFor();
    await signOut();
    await ended.getByRole("button", { name: "Create passkey" }).click();
    check("A page whose session ended elsewhere leads to the sign-in", await ended.waitForURL(`${ORIGIN}/sign-in`).then(() => true, () => false));
    const cookie = copy.map(({ name, value }) => `${name}=${value}`).join("; ");
    const opened = await Promise.all(["/passkey", "/threads", "/settings", "/api/session", "/api/threads"].map(async (at) => `${at} ${(await fetch(`${SITE}${at}`, { headers: { cookie }, redirect: "manual" })).status}`));
    check("A copy of its cookies opens no page and no route", opened.every((one) => /30[37]$/.test(one)), opened.join(", "));

    // Who has only an earlier passkey there hears what to do.
    const other = await (await browser.newContext(WIDE)).newPage();
    const second = await other.context().newCDPSession(other);
    await second.send("WebAuthn.enable");
    const alone = await second.send("WebAuthn.addVirtualAuthenticator", { options });
    await addEarlier(second, alone.authenticatorId);
    await other.goto(`${ORIGIN}/sign-in`);
    await other.locator("input[name=passkey-email]").fill(person.email);
    await other.getByRole("button", { name: "Sign in with passkey" }).click();
    check("With only an earlier passkey the page says what to do, in the same words", await other.getByText("No passkey was used").waitFor({ timeout: 70_000 }).then(() => true, () => false));
    await other.screenshot({ path: path.join(FOLDER, "8-only-an-earlier-passkey.png") });

    const phone = await (await browser.newContext(PHONE)).newPage();
    await phone.goto(`${ORIGIN}/sign-in`);
    await phone.screenshot({ path: path.join(FOLDER, "7-phone.png") });
    const wide = await phone.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    check("The sign-in fits a phone", !wide);
  } catch (error) {
    check("The browser got to the end", false, /** @type {Error} */ (error).message.split("\n")[0]);
    for (const page of browser.contexts().flatMap((context) => context.pages())) await page.screenshot({ path: path.join(FOLDER, "failed.png") }).catch(() => {});
  } finally {
    await browser.close();
    removeUser(person.id);
  }
}

mkdirSync(FOLDER, { recursive: true });
const folder = mkdtempSync(path.join(tmpdir(), "anvil-sign-in-"));
const closing = [() => rmSync(folder, { recursive: true, force: true })];
try {
  for (const email of TEST_PEOPLE) addUser(sql("select user_id from public.people where email = :'email';", { email }), email);
  const mcp = await serveMcp(folder);
  closing.push(() => mcp.close());
  const publisher = await servePublisher();
  closing.push(() => publisher.close());
  const { next, log } = await serveSite();
  closing.push(() => next.kill(), () => writeFileSync(path.join(FOLDER, "log.txt"), log.join("")));
  const safe = await serveSafely(folder);
  closing.push(() => safe.server.close());
  await Promise.all([checkTestPeople().then(checkBot), checkGitHub(), process.env.BROWSER === "no" || checkBrowser(safe.key)]);
} finally {
  for (const close of closing) close();
  TEST_PEOPLE.forEach(removeUser);
}
const failed = checks.filter((passed) => !passed).length;
console.log(`${checks.length - failed} of ${checks.length} passed`);
process.exit(failed ? 1 : 0);
