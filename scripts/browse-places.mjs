// Where threads are in the list: settle, pin, snooze, tests, and what the job of every minute settles by itself. Most of
// the threads are made in the database, each in one transaction that also ends it, so that no machine starts for them.
import { execFileSync } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import path from "node:path";
import { lookAtFiles, storeFiles } from "./browse-files.mjs";
import { E2E, pause, query, REPOSITORY } from "./production.mjs";

const SIZES = [{ width: 1440, height: 900 }, { width: 393, height: 852 }];
const THEMES = ["light", "dark"];
const SIDEWAYS = { width: 852, height: 393 };
const KEYBOARD_PX = 157;
const NARROWEST = { width: 320, height: 640 };
const ONE_LINE_PX = 48;
// The job runs every minute.
const JOB_MS = 4 * 60_000;
const LIST_MS = 25_000;
const START_MS = 5 * 60_000;

const PLAN = "<h1>Plan</h1><p>Nothing to do.</p>";
const BROKE = { failure: { code: "agent_error", message: "It broke, for this check." } };
/** @returns {[string, object]} */
const done = (delivery, response = "Done.") => ["finish", { response, outputs: delivery ? { delivery } : {} }];
/** @type {[string, object]} */
const failed = ["fail", BROKE];

const ending = ([action, detail]) =>
  `select state from public.transition_thread(:'id', '${action}', 'system', p_detail => '${JSON.stringify(detail)}'::jsonb) \\gset ended_`;
export const finishing = (response) => ending(done(undefined, response));
const placing = (place) => `select state from public.place_thread(:'id', '${JSON.stringify(place)}'::jsonb) \\gset placed_`;
const LATER = placing({ snoozed_until: "2099-01-01T00:00:00Z" });
// A message to it is stored and shown, and AWS has no room for its machine, as Verify rehearses it.
const NO_MACHINE = "update public.threads set rehearsed_aws_error = 'InsufficientInstanceCapacity' where id = :'id';";
const READ = "update public.threads set read_version = state_version, read_at = now() where id = :'id';";
const DAYS_AGO = "update public.threads set updated_at = now() - interval '3 days', read_at = null, used_at = null where id = :'id';";
export const proposing = (spec) => `select state from public.submit_plan(:'id', 1, '${JSON.stringify(spec)}', '${PLAN}', '${createHash("sha256").update(PLAN).digest("hex")}',
  'Nothing to do', '[]', 'system', p_state_version => 2) \\gset planned_`;
// A whole plan, because the pages of Plans show every one that is stored.
const WAITS = proposing({
  title: "A check that waits",
  plan_type: "feature",
  identity: { thread_id: "check", plan_version: 1 },
  goal: { summary: "Nothing changes", out_of_scope: "Everything" },
  diagram: { layout: "dependency-graph", claim: "One step is all there is", nodes: [{ id: "a", label: "Wait", kind: "check" }], edges: [] },
  steps: [{ title: "Wait", changes: null, check: "The thread still waits", after: [] }],
  risks: [], questions: [],
});

// What happens to a thread after it began, in one transaction.
const makeWith = (attachments, title, ...then) =>
  query(
    `begin;
select id from public.create_thread(p_prompt => :'title', p_profile => 'code', p_attachments => :'attachments',
  p_owner_id => (select user_id from public.people where email = :'e2e'),
  p_project_id => (select p.id from public.projects p join public.people u on u.user_id = p.owner_id where u.email = :'e2e' and p.repository = :'repository')) \\gset
select state from public.transition_thread(:'id', 'start', 'system') \\gset began_
${then.join("\n")}
select :'id';
commit;`,
    { title, e2e: E2E, repository: REPOSITORY, attachments: JSON.stringify(attachments) },
  );
export const make = (title, ...then) => makeWith([], title, ...then);

const stateOf = (id) => query("select state from public.threads where id = :'id';", { id });
const placeOf = (id) => query("select public.place(t) || coalesce(' ' || settled_because, '') from public.threads t where id = :'id';", { id });

async function become(id, wanted, patience = 15_000) {
  for (const from = Date.now(); ; await pause(500)) {
    const place = await placeOf(id);
    if (place === wanted || Date.now() - from > patience) return place;
  }
}

// Presses the button with these words, or what starts with them in a menu, where a time follows. Then it looks once per
// frame until the page says the result.
const press = (page, words, inside, text) =>
  page.evaluate(
    async (what) => {
      const seen = (selector) =>
        [...document.querySelectorAll(selector)].filter((found) => found.checkVisibility({ visibilityProperty: true }) && found.getBoundingClientRect().width);
      const button =
        seen("[role=menuitem]").find((found) => found.textContent.startsWith(what.words)) ?? seen("button").find((found) => found.textContent.trim() === what.words);
      if (!button) throw new Error(`There is no ${what.words}`);
      const from = performance.now();
      button.click();
      const frame = () => new Promise(requestAnimationFrame);
      while (!seen(what.inside).some(({ innerText }) => innerText.includes(what.text))) {
        if (performance.now() - from > 10_000) throw new Error(`${what.words} did not show ${what.text} within 10 s`);
        await frame();
      }
      await frame();
      return Math.round(performance.now() - from);
    },
    { words, inside, text },
  );

// Tells a slow database from a slow website, at the moment of a failure. Only names of tables and functions and counts,
// because the log is public.
async function whatTheDatabaseDoes() {
  try {
    return await query(
      `with asked as (
         select coalesce(substring(query from '"public"\\."(\\w+)"'), 'other') as what, wait_event_type as waits, clock_timestamp() - query_start as since
         from pg_stat_activity where usename = 'authenticator' and state = 'active'
       ) select 'The database works on ' || count(*) || ' requests of the website' || coalesce(': ' || string_agg(what || ' for ' || round(extract(epoch from since)::numeric, 1) || ' s' || coalesce(', waits for ' || waits, ''), '; '), '') from asked;`,
    );
  } catch (error) {
    return `The database did not answer the check: ${/** @type {Error} */ (error).message.split("\n")[0]}`;
  }
}

// The last pull request that was merged, and the last one that was closed without it.
async function endedPullRequests() {
  const token = process.env.GITHUB_TOKEN;
  const response = await fetch(`https://api.github.com/repos/${REPOSITORY}/pulls?state=closed&sort=updated&direction=desc&per_page=100`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for the pull requests`);
  const pulls = await response.json();
  return { merged: pulls.find(({ merged_at }) => merged_at), closed: pulls.find(({ merged_at }) => !merged_at) };
}

export async function usePlaces({ open, launch, check, site, headers, folder, nonce, atOnce, works }) {
  const made = [];
  const name = (what) => `Browser check ${nonce} ${what}`;
  const create = async (what, ...then) => {
    const id = await make(name(what), ...then);
    made.push(id);
    return id;
  };
  const hrefOf = (id) => `/threads/${id}`;
  const post = (id, body) => fetch(`${site}/api/threads/${id}`, { method: "POST", headers, body: JSON.stringify(body) });
  const phone = { isMobile: true, hasTouch: true, deviceScaleFactor: 3 };
  const listOf = (page) => page.locator("nav[aria-label=Threads]:visible");
  const rowOf = (page, id) => listOf(page).locator(`a[href="${hrefOf(id)}"]`);
  const inSection = (page, title, id) => listOf(page).locator(`section[aria-label="${title}"] a[href="${hrefOf(id)}"]`);

  // The colors change on the same page.
  const picturesOf = (page, size) => async (picture) => {
    for (const colorScheme of THEMES) {
      await page.emulateMedia({ colorScheme });
      await pause(400);
      await page.screenshot({ path: path.join(folder, `places-${picture}-${size}-${colorScheme}.png`) });
    }
  };

  async function byHand(view, viewport) {
    const touch = viewport.width < 1000;
    const size = `${viewport.width}x${viewport.height}`;
    const on = `at ${size}`;
    const ended = (what) => create(`${what} ${size}`, ending(done()), NO_MACHINE);
    const [settled, pinned, snoozed] = [await ended("settled"), await ended("pinned"), await ended("snoozed")];
    const rehearsal = await create(`rehearsal ${size}`, ending(done()), "update public.threads set is_rehearsal = true where id = :'id';");
    const page = await view(viewport, hrefOf(settled), touch ? phone : {});
    const keep = picturesOf(page, size);
    const header = page.locator("[data-fill] header");
    const says = (words) => header.getByText(words, { exact: true });
    const openActions = async (button) => {
      await button.click();
      await page.getByRole("menu").waitFor();
    };
    const actionsOf = (id) => listOf(page).locator(`div:has(> a[href="${hrefOf(id)}"]) > button[aria-haspopup=menu]`);

    // The answer is held back, so what shows cannot come from anvil.
    const { promise: held, resolve: release } = /** @type {PromiseWithResolvers<void>} */ (Promise.withResolvers());
    const address = `${site}/api${hrefOf(settled)}`;
    await page.route(address, async (route) => {
      if (/"settled"/.test(route.request().postData() ?? "")) await held;
      await route.continue().catch(() => {});
    });
    await page.getByRole("article", { name: "Claude" }).first().waitFor();
    const settle = async (picture) => {
      if (touch) {
        await openActions(header.getByRole("button", { name: /^More for/ }));
        if (picture) await keep(picture);
      }
      return press(page, "Settle", "[data-fill] header", "Settled");
    };
    const settleMs = await settle("1-actions");
    await page.getByRole("button", { name: "Undo" }).locator("visible=true").first().waitFor();
    const before = await placeOf(settled);
    await keep("2-settled");
    const from = Date.now();
    await page.getByRole("button", { name: "Undo" }).locator("visible=true").first().click();
    await says("Settled").waitFor({ state: "detached" });
    const undoMs = Date.now() - from;
    // Undo goes through the pointer of Playwright, which waits until the button is still, so it is given more.
    check(`Settle and Undo show at once and do not wait for anvil ${on}`, settleMs <= atOnce && undoMs <= 1000 && before === "current", `${settleMs} ms, Undo ${undoMs} ms with the click`);
    release();
    await page.unroute(address);
    await pause(1500);
    check(`Undo keeps a thread in the list ${on}`, (await become(settled, "current")) === "current");

    await settle();
    const stored = await become(settled, "settled owner");
    await page.goto(`${site}/threads`);
    await rowOf(page, pinned).waitFor();
    const fold = listOf(page).getByRole("button", { name: /^Settled \d+/ });
    const folded = (await fold.getAttribute("aria-expanded")) === "false" && (await rowOf(page, settled).count()) === 0;
    check(`A settled thread leaves the list, also after the page loads again ${on}`, stored === "settled owner" && folded, stored);
    await keep("3-list");

    await page.getByRole("searchbox", { name: "Filter threads" }).locator("visible=true").fill(name(`settled ${size}`));
    await rowOf(page, settled).waitFor();
    const found = await rowOf(page, settled).getAttribute("title");
    check(`Search finds a settled thread and says that it is settled ${on}`, /, settled/.test(found) && (await rowOf(page, pinned).count()) === 0);
    await keep("4-search");
    await rowOf(page, settled).click();
    await says("Settled").waitFor();
    await page.getByLabel("Ask for a follow-up").fill("Reply only with the word back. Use no tools.");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await says("Settled").waitFor({ state: "detached" });
    const returned = await become(settled, "current");
    await keep("5-message");
    await post(settled, { action: "stop" });
    check(`A message brings a settled thread back ${on}`, returned === "current", returned);

    await page.goto(`${site}/threads`);
    await openActions(actionsOf(pinned));
    const pinMs = await press(page, "Pin", "[role=status]", "Pinned");
    await inSection(page, "Pinned", pinned).waitFor();
    await keep("6-pinned");
    await openActions(actionsOf(snoozed));
    const snoozeMs = await press(page, "Snooze until tomorrow", "[role=status]", "Snoozed until");
    await rowOf(page, snoozed).waitFor({ state: "detached" });
    await listOf(page).getByRole("button", { name: /^Snoozed \d+/ }).click();
    await inSection(page, "Snoozed", snoozed).waitFor();
    await keep("7-snoozed");
    check(`Pin and snooze show at once ${on}`, Math.max(pinMs, snoozeMs) <= atOnce, `${pinMs} and ${snoozeMs} ms`);
    const slept = await become(snoozed, "snoozed");
    const told = (await page.locator("[role=status]:visible").allInnerTexts()).join(" ").replaceAll("\n", " ").trim();
    await query("update public.threads set snoozed_until = now() - interval '1 second' where id = :'id';", { id: snoozed });
    await inSection(page, "anvil", snoozed).waitFor({ timeout: LIST_MS });
    await keep("8-awake");
    check(`A snoozed thread comes back when its time is over ${on}`, slept === "snoozed" && (await placeOf(snoozed)) === "current", `${slept}, and the page said: ${told || "nothing"}`);

    const hidden = (await rowOf(page, rehearsal).count()) === 0;
    await page.getByRole("button", { name: /^Show:/ }).locator("visible=true").click();
    await page.getByRole("menuitemradio", { name: /^Tests/ }).click();
    await rowOf(page, rehearsal).waitFor();
    const alone = (await rowOf(page, pinned).count()) === 0;
    await keep("9-tests");
    check(`Tests are not in the list, and a filter shows them ${on}`, hidden && alone);
  }

  // What must stay is as old as what settles, and the same run of the job looks at all of it.
  async function byItself(view) {
    if (!works) throw new Error("There is no thread that can work");
    // The thread that has a machine.
    const sent = await post(works, { action: "send", key: randomUUID(), message: 'Run "sleep 280" with Bash, then say done.', model: "sonnet", attachments: [] });
    if (!sent.ok) throw new Error(`The thread that works did not take a message: ${sent.status}`);
    for (const from = Date.now(); (await stateOf(works)) !== "running"; await pause(2000)) {
      if (Date.now() - from > START_MS) throw new Error("The thread that works did not start");
    }

    const inRepository = `update public.threads set repository = '${REPOSITORY}' where id = :'id';`;
    const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const stays = {
      "it waits for an answer": await create("waits", WAITS, DAYS_AGO),
      "it failed and nobody saw it": await create("failed", ending(failed), DAYS_AGO),
      "its commits were not pushed and nobody saw it": await create("not pushed", ending(done({ status: "failed", message: "Not pushed, for this check." })), DAYS_AGO),
      "it is pinned": await create("kept", ending(done()), placing({ pinned: true }), DAYS_AGO),
      "it is snoozed": await create("asleep", ending(done()), LATER, DAYS_AGO),
      "it was used today": await create("fresh", ending(done())),
      "its change is in main and its result was not read": await create("landed", ending(done({ status: "published", branch: "main", commit })), inRepository),
      "it works": works,
    };
    await query("update public.threads set updated_at = now() - interval '3 days' where id = :'id';", { id: works });
    const goes = {
      "it was read and is old": [await create("old", ending(done()), READ, DAYS_AGO), "settled inactive"],
      "it was not read and is old": [await create("old unread", ending(done()), DAYS_AGO), "settled inactive"],
      "it failed, was seen and is old": [await create("failed seen", ending(failed), READ, DAYS_AGO), "settled inactive"],
    };
    // These ended before their real pull request did, and were used just now, so that only GitHub can settle them.
    for (const [how, pull] of Object.entries(await endedPullRequests())) {
      if (!pull) throw new Error(`There is no pull request that was ${how}`);
      const { closed_at, head } = pull;
      const ended = `update public.threads set updated_at = '${closed_at}'::timestamptz - interval '1 hour', used_at = now() where id = :'id';`;
      goes[`its pull request was ${how}`] = [await create(how, ending(done({ status: "published", branch: head.ref, commit: head.sha })), inRepository, ended), "settled landed"];
    }
    const ends = await Promise.all(Object.entries(goes).map(async ([why, [id, wanted]]) => ({ why, wanted, place: await become(id, wanted, JOB_MS) })));
    for (const { why, wanted, place } of ends) check(`The job settles a thread by itself when ${why}`, place === wanted, place);
    for (const [why, id] of Object.entries(stays)) {
      const place = await placeOf(id);
      check(`The job does not settle a thread when ${why}`, place === (why === "it is snoozed" ? "snoozed" : "current"), place);
    }

    const page = await view(NARROWEST, hrefOf(works), phone);
    const oneLine = async (when) => {
      const area = page.locator("[data-fill] textarea");
      await area.waitFor();
      const high = await area.evaluate(({ clientHeight }) => clientHeight);
      check(`The words of the empty composer take one line at 320 px, ${when}`, high <= ONE_LINE_PX, `${high} px high`);
    };
    await page.getByRole("button", { name: "Stop", exact: true }).waitFor();
    await oneLine("while the thread works");
    await post(works, { action: "stop" });

    // Opening it is reading it, and the next run of the job settles it.
    const landed = stays["its change is in main and its result was not read"];
    await page.goto(`${site}${hrefOf(landed)}`);
    await page.getByRole("article", { name: "Claude" }).first().waitFor();
    await oneLine("when it is done");
    await page.screenshot({ path: path.join(folder, `places-composer-${NARROWEST.width}x${NARROWEST.height}.png`) });
    const after = await become(landed, "settled landed", JOB_MS);
    check("The job settles a thread whose change is in main once its result was read", after === "settled landed", after);

    const wakes = {
      "comes back early when it fails": [await create("snoozed fails", LATER, ending(failed)), "current"],
      "comes back early when it needs an answer": [await create("snoozed waits", LATER, WAITS), "current"],
      "stays snoozed when it is done": [await create("snoozed done", LATER, ending(done())), "snoozed"],
    };
    for (const [what, [id, wanted]] of Object.entries(wakes)) {
      const place = await placeOf(id);
      check(`A snoozed thread that works ${what}`, place === wanted, place);
    }
    const written = await create("snoozed gets a message", ending(done()), LATER, NO_MACHINE);
    const key = randomUUID();
    const woke = await post(written, { action: "send", key, message: "Reply only with the word awake. Use no tools.", model: "sonnet", attachments: [] });
    const awake = await placeOf(written);
    await post(written, { action: "stop" });
    check("A message wakes a snoozed thread", woke.ok && awake === "current", `${woke.status}, ${awake}`);
  }

  async function inSettings(view, viewport) {
    const saved = () => query("select coalesce(public.settle_after_days(user_id)::text, 'never') from public.people where email = :'e2e';", { e2e: E2E });
    const size = `${viewport.width}x${viewport.height}`;
    const page = await view(viewport, "/settings", viewport.width < 1000 ? phone : {});
    const days = page.getByRole("button", { name: /^Settle without activity:/ });
    const found = [await days.innerText()];
    for (const [label, wanted] of [["Never", "never"], ["After 2 days", "2"]]) {
      await days.click();
      await page.getByRole("menuitemradio", { name: label }).click();
      for (const from = Date.now(); (await saved()) !== wanted && Date.now() - from < 15_000; ) await pause(500);
      found.push(await saved());
      await page.reload();
      await page.getByRole("button", { name: `Settle without activity: ${label}` }).waitFor();
    }
    await days.scrollIntoViewIfNeeded();
    await picturesOf(page, size)("10-settings");
    check(`Settings keeps when threads settle, also never, at ${size}`, found.map((text) => text.trim()).join() === "After 2 days,never,2", found.join(", "));
  }

  // Chromium says what a screen reader would miss only when it has one to serve.
  async function withAScreenReader(view) {
    const id = await create("menus", ending(done()));
    const browser = await launch({ args: ["--force-renderer-accessibility"] });
    try {
      for (const viewport of SIZES) {
        const touch = viewport.width < 1000;
        const page = await view(viewport, hrefOf(id), touch ? phone : {}, browser);
        const said = [];
        page.on("console", (message) => ["warning", "error"].includes(message.type()) && said.push(message.text().slice(0, 200)));
        const shown = (words) => page.getByRole("button", { name: words }).locator("visible=true").first();
        const use = (words) => (touch ? shown(words).tap() : shown(words).click());
        const menu = page.getByRole("dialog", { name: "Threads and pages" });
        const openMenu = async () => {
          await use("Open the menu");
          await menu.waitFor();
          await pause(400);
        };
        await page.getByRole("article", { name: "Claude" }).first().waitFor();
        const closings = [() => use("Close the menu"), () => page.keyboard.press("Escape"), () => page.goBack()];
        for (const close of touch ? closings : []) {
          await openMenu();
          await close();
          await menu.waitFor({ state: "detached" });
          await pause(400);
        }
        for (const [words, inMenu] of [["Go to", true], [/^Show:/, true], [/^More for/, true], [/^(Files and model|Model):/, false]]) {
          if (touch && inMenu) await openMenu();
          await use(words);
          await pause(400);
          await page.keyboard.press("Escape");
          await pause(400);
          if (await menu.count()) await page.keyboard.press("Escape");
          await menu.waitFor({ state: "detached" });
        }
        check(`Using the menus logs no warning at ${viewport.width}x${viewport.height}`, !said.length, [...new Set(said)].join("; "));
      }
    } finally {
      await browser.close();
    }

    const page = await view(SIDEWAYS, hrefOf(id), phone);
    await page.getByLabel("Ask for a follow-up").tap();
    await page.setViewportSize({ width: SIDEWAYS.width, height: SIDEWAYS.height - KEYBOARD_PX });
    await pause(400);
    const { above, log } = await page.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(/** @type {Element} */ (document.querySelector("[data-fill] h1")));
      return { above: Math.round(range.getBoundingClientRect().top), log: /** @type {Element} */ (document.querySelector("[role=log]")).clientHeight };
    });
    await page.screenshot({ path: path.join(folder, "places-title-beside-keyboard-852x393.png") });
    check("The title does not touch the edge beside a keyboard at 852x393", above >= 4, `${above} px above it, ${log} px of conversation`);
  }

  async function inTheViewer(view) {
    const maker = await view(SIZES[0], "/threads");
    const id = await makeWith(await storeFiles({ page: maker, site, headers }), name("files"), ending(done()));
    made.push(id);
    await maker.context().close();
    for (const viewport of SIZES) await lookAtFiles({ page: await view(viewport, hrefOf(id), viewport.width < 1000 ? phone : {}), check, folder });
  }

  // Nothing is deleted. The list of the e2e user stays as short as it was.
  async function putAway() {
    if (works && ["queued", "running"].includes(await stateOf(works))) await post(works, { action: "stop" });
    for (const id of made) {
      const state = await stateOf(id);
      if (state === "waiting") await post(id, { action: "cancel" });
      else if (state === "queued" || state === "running") await post(id, { action: "stop" });
      await query(placing({ settled: true }), { id });
    }
  }

  const problems = [];
  // A page that failed does not stay open, because it would go on asking anvil for the list beside the other checks.
  async function attempt(what, work) {
    const pages = [];
    const view = async (...how) => {
      const page = await open(...how);
      pages.push(page);
      page.setDefaultTimeout(30_000);
      // The server draws the page, so its buttons are there before they do anything.
      await page.waitForLoadState("load");
      return page;
    };
    try {
      await work(view);
    } catch (error) {
      problems.push(`${what}: ${/** @type {Error} */ (error).message}\n${await whatTheDatabaseDoes()}`);
    } finally {
      await Promise.all(pages.map((page) => page.context().close().catch(() => {})));
    }
  }
  const everySize = async (what, work) => {
    for (const viewport of SIZES) await attempt(`${what} at ${viewport.width}`, (view) => work(view, viewport));
  };
  try {
    await Promise.all([
      attempt("Settling by itself", byItself),
      (async () => {
        await everySize("Places", byHand);
        await attempt("Menus", withAScreenReader);
        await attempt("Files", inTheViewer);
      })(),
    ]);
    // After the rest, because Never also keeps the job from settling what is checked there.
    await everySize("Settings", inSettings);
  } finally {
    await attempt("Putting the threads away", putAway);
  }
  return problems;
}
