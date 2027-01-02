// Uses Flows the way a person does: starts runs on the screen, follows them, answers and cancels them. A version of a
// recipe that passed is not run again. The screen itself is looked at every time, with the runs of earlier checks.
// Everything happens on a scratch branch, never on main.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { chooseSonnet } from "./browse-models.mjs";
import { make, proposing } from "./browse-places.mjs";
import { E2E, query, REPOSITORY } from "./production.mjs";

const LOOK_MS = 4000;
const RUN_MS = 60 * 60_000;
const THREAD_MS = 15 * 60_000;
const FINAL = ["done", "failed", "canceled"];
// How a step of an ended run ends. One that the run did not get to was skipped.
const ENDED = [...FINAL, "skipped"];
const WORDS = { queued: "Queued", running: "Running", waiting: "Waiting for GitHub", done: "Done", failed: "Failed", canceled: "Canceled" };

// What writes the flow of a plan is part of its title, so that another version of it runs again.
const WRITER = createHash("sha256").update(["flow", "streams"].map((name) => readFileSync(`packages/server/src/plans/${name}.ts`, "utf8")).join("")).digest("hex").slice(0, 8);
const PLAN = `Describe two packages, flow ${WRITER}`;
const describing = (name) => ({
  title: `Describe ${name}`,
  changes: `Creates docs/packages/${name}.md: at most ten lines that say what packages/${name} is for`,
  check: "The file exists and has at most ten lines",
  after: [], simple: true,
});

// The words of each run stay the same, so that a later check finds the run that passed.
const RUNS = {
  onePr: {
    recipe: "one-pr",
    title: "One pull request",
    ends: "done",
    asked: "On the page for an address that does not exist, apps/web/app/not-found.tsx, add one short sentence that says the address may have a mistake. Use what packages/ui already has. Change nothing else, and commit it.",
  },
  pictures: { recipe: "visual-evidence", title: "Before and after pictures", ends: "done", asked: "Say what anvil is on the sign-in page" },
  plan: { recipe: `plan-${PLAN.toLowerCase().replaceAll(",", "").replaceAll(" ", "-")}`, title: PLAN, ends: "done", asked: PLAN },
  fails: { recipe: "one-pr", title: "One pull request", ends: "failed", asked: "Reply only with the word hello. Change nothing in the repository and commit nothing." },
};
const SENT_BACK = "Make that sentence shorter: at most eight words. Commit it.";

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const wordOf = ({ state, asks, plans }) =>
  asks.some(({ waitsFor }) => waitsFor === "you") || plans.length ? "Needs you" : asks.length ? `Waiting for ${asks[0].waitsFor}` : WORDS[state];

export async function useFlows({ site, folder, headers, open, check, misfits, viewOf, nonce, wide, phone, themes, atOnce, threads }) {
  const runs = new Set();
  const problems = [];
  const taken = new Set();
  const main = (page) => page.getByRole("main");
  const send = (href, body) => fetch(`${site}/api${href}`, { method: "POST", headers, body: JSON.stringify(body) });
  const runOf = async (id) => {
    const run = await viewOf(`/recipes/${id}`);
    if (!run) throw new Error(`${id} does not exist`);
    for (const { threadId } of run.steps) if (threadId) threads.add(threadId);
    return run;
  };

  async function until(what, patience, look) {
    for (const from = Date.now(); Date.now() - from < patience; await pause(LOOK_MS)) {
      const found = await look();
      if (found) return found;
    }
    throw new Error(`${what} did not happen within ${Math.round(patience / 60_000)} min`);
  }

  // What each page asked anvil and got no answer to yet.
  const unanswered = new WeakMap();
  const openOn = async (small, address) => {
    const page = small
      ? await open(phone.viewport, address, { ...phone, isMobile: true, hasTouch: true })
      : await open(wide, address);
    page.setDefaultTimeout(30_000);
    const asked = new Map();
    unanswered.set(page, asked);
    page.on("request", (request) => request.url().includes("/api/") && asked.set(request, Date.now()));
    for (const end of ["requestfinished", "requestfailed"]) page.on(end, (request) => asked.delete(request));
    await page.waitForLoadState("load");
    return page;
  };

  // A press before the page listens does nothing, so it is repeated until it shows.
  async function tab(page, name) {
    const choice = main(page).getByRole("group", { name: "Show" }).getByRole("button", { name });
    for (let press = 0; press < 10; press += 1) {
      await choice.click();
      if ((await choice.getAttribute("aria-pressed")) === "true") return;
      await pause(300);
    }
    throw new Error(`${name} could not be chosen`);
  }

  const wrongOn = async (page, small) => [
    ...(small ? await misfits(page) : []),
    ...(await page.evaluate(() => /** @type {HTMLElement[]} */ ([document.documentElement, document.querySelector("main")]).filter((area) => area.scrollWidth > area.clientWidth + 1).map(({ tagName }) => `${tagName} scrolls sideways`))),
  ];

  const waitsFor = (page) =>
    [...(unanswered.get(page) ?? [])].map(([request, since]) => `${request.method()} ${new URL(request.url()).pathname} for ${Date.now() - since} ms`).join(", ") || "nothing";

  // Tells a page that waits for anvil from one that draws the wrong thing.
  const whatItShows = async (page) => `It waits for ${waitsFor(page)}. ${await saysAndGot(page)}`;
  const saysAndGot = (page) =>
    page
      .evaluate(() => {
        const answers = /** @type {PerformanceResourceTiming[]} */ (performance
          .getEntriesByType("resource"))
          .filter(({ name }) => name.includes("/api/recipes"))
          .map(({ name, startTime, duration, responseStatus, serverTiming }) => `${new URL(name).pathname} ${responseStatus} at ${Math.round(startTime)} after ${Math.round(duration)} ms (${serverTiming.map((part) => `${part.name} ${part.description || Math.round(part.duration)}`).join(", ")})`);
        return `${location.pathname} ends with "${document.querySelector("main")?.innerText.replace(/\s+/g, " ").slice(-120)}" after ${Math.round(performance.now())} ms. Answers: ${answers.slice(-3).join("; ") || "none"}`;
      })
      .catch((error) => `The page could not be read: ${error.message.split("\n")[0]}`);

  // Pictures and measured presses take turns, so that drawing one page does not slow down what is measured on another.
  /** @type {Promise<unknown>} */
  let last = Promise.resolve();
  /**
   * @template T
   * @param {() => Promise<T>} work
   */
  const alone = (work) => {
    const mine = last.then(work);
    last = mine.catch(() => {});
    return mine;
  };

  // A picture loads once it is in sight, so each one is brought there and waited for. Then the page is as it was.
  async function seePictures(area) {
    const from = Date.now();
    const pictures = await area.locator("img:visible").all();
    const scrolled = await main(area.page()).evaluate((page) => page.scrollTop);
    for (const picture of pictures) {
      await picture.scrollIntoViewIfNeeded();
      await picture.evaluate(async (image) => {
        for (const from = performance.now(); !(image.complete && image.naturalWidth); ) {
          if (performance.now() - from > 30_000) throw new Error(`The picture ${image.src} did not load within 30 s`);
          await new Promise(requestAnimationFrame);
        }
        await image.decode();
      });
    }
    if (pictures.length) await main(area.page()).evaluate((page, top) => page.scrollTo({ top, behavior: "instant" }), scrolled);
    return { count: pictures.length, ms: Date.now() - from };
  }

  // Both sizes, each on one page that is drawn light and dark. A run may move on before its picture is taken, and then
  // there is none.
  const shoot = (name, address, prepare) => alone(async () => {
    const wrong = [];
    const seen = [];
    const made = await Promise.all(
      [false, true].map(async (small) => {
        const page = await openOn(small, address);
        const { width, height } = small ? phone.viewport : wide;
        const keep = async (part) => {
          for (const colorScheme of themes) {
            await page.emulateMedia({ colorScheme });
            await pause(400);
            await page.screenshot({ path: path.join(folder, `flows-${name}${part}-${width}x${height}-${colorScheme}.png`) });
          }
        };
        try {
          if ((await prepare(page)) === false) return 0;
          seen.push(await seePictures(main(page)));
          await keep("");
          wrong.push(...(await wrongOn(page, small)).map((found) => `${width}x${height}: ${found}`));
          const steps = main(page).getByRole("list", { name: "Steps" });
          if (small && (await steps.count())) {
            await steps.evaluate((graph) => graph.scrollIntoView({ block: "start" }));
            await keep("-steps");
          }
          return 1;
        } catch (error) {
          throw new Error(`${/** @type {Error} */ (error).message.split("\n")[0]} ${await whatItShows(page)}`, { cause: error });
        } finally {
          await page.context().close();
        }
      }),
    );
    if (!made.some(Boolean)) return console.log(`No picture of ${name}: it had moved on`);
    check(`Flows, ${name}: fits 1440x900 and 393x852`, !wrong.length, [...new Set(wrong)].slice(0, 3).join(", "));
    return seen;
  });

  const node = (page, id) => main(page).locator(`[data-node="${id}"]`);
  // A step can be outside the part of the canvas that shows. The focus brings it there, as it does with the keyboard.
  const pressStep = async (page, id) => {
    await node(page, id).focus();
    await node(page, id).click();
  };
  const says = (page, word) => main(page).locator("header").getByText(word, { exact: true });

  // One picture for each state of each kind of run.
  async function shootRun(kind, run, word) {
    const name = `${kind}-${word.toLowerCase().replaceAll(" ", "-")}`;
    if (taken.has(name)) return;
    taken.add(name);
    await shoot(name, `/flows/${run.id}`, async (page) => {
      await main(page).getByRole("list", { name: "Steps" }).waitFor();
      return says(page, word).waitFor({ timeout: 8000 }).then(() => true, () => false);
    });
  }

  // Presses a button and looks once per frame until the page says what it should.
  const press = (button, wanted) => alone(() =>
    button.evaluate(async (element, { address, text }) => {
      const from = performance.now();
      element.click();
      while (!new RegExp(address).test(location.pathname) || !/** @type {HTMLElement} */ (document.querySelector("main")).innerText.includes(text)) {
        if (performance.now() - from > 20_000) throw new Error(`"${text}" did not show within 20 s`);
        await new Promise(requestAnimationFrame);
      }
      return Math.round(performance.now() - from);
    }, wanted));

  // Fills in the form of the recipe and starts it.
  async function start(page, { title, recipe }, fill) {
    await page.goto(`${site}/flows`);
    await tab(page, "Start");
    const card = main(page).getByRole("region", { name: title, exact: true });
    await card.getByRole("button", { name: `Set up and start: ${title}`, exact: true }).click();
    await fill(card);
    await chooseSonnet(page, card);
    const ms = await press(card.getByRole("button", { name: "Start", exact: true }), { address: "^/flows/run_", text: "Steps" });
    const id = new URL(page.url()).pathname.split("/").at(-1);
    runs.add(id);
    check(`${title}: a started run shows at once`, ms <= atOnce, `${ms} ms`);
    const stored = await until(`Storing ${id}`, 60_000, async () => {
      if (await main(page).getByText("The flow did not start").count()) throw new Error(`${title} did not start: ${await main(page).innerText()}`);
      return viewOf(`/recipes/${id}`);
    });
    check(`${title}: a person started it, and no bot is named`, stored.recipe === recipe && stored.by === "you", `${id}, started by ${stored.by}`);
    return id;
  }

  const choose = async (card, label, option) => {
    await card.getByRole("button", { name: new RegExp(`^${label}`) }).click();
    await card.page().getByRole("menuitemradio", { name: option }).click();
  };

  const question = (page, id) => main(page).getByRole("region").filter({ has: page.locator(`a[href="/flows/${id}"]`) });

  async function findQuestion(page, run) {
    await tab(page, /^Needs you/);
    await main(page).locator("[data-question]").waitFor();
    // Another run can have the same title, so each one is opened until it is this run. The list changes with each press.
    const others = main(page).getByRole("button", { name: `Answer: ${run.title}`, exact: true });
    for (let index = 0; index < 10 && !(await question(page, run.id).count()); index += 1) {
      const count = await others.count();
      if (count) await others.nth(index % count).click();
      await pause(200);
    }
    await question(page, run.id).waitFor();
    return question(page, run.id);
  }

  // Everything that is needed to decide is there before a button is pressed.
  async function readQuestion(card, kind) {
    await card.getByText("What was asked").waitFor();
    if (kind === "pictures") {
      const pictures = card.getByRole("list", { name: "Pictures" });
      await pictures.locator("img").first().waitFor();
      return `${(await seePictures(pictures)).count} pictures`;
    }
    await card.getByRole("link", { name: /^Pull request #\d+$/ }).waitFor();
    const changes = card.getByRole("region", { name: "Changes" });
    await changes.waitFor();
    return (await changes.locator("p").first().innerText()).replace(/\s+/g, " ");
  }

  async function answer(page, kind, run, { choice, note }) {
    await page.goto(`${site}/flows`);
    const card = await findQuestion(page, run);
    const context = await readQuestion(card, kind);
    check(`${run.flow}: the question comes with what is needed to decide it`, kind !== "pictures" || context.startsWith("6 "), context);
    if (!taken.has(`needs-you-${kind}`)) {
      taken.add(`needs-you-${kind}`);
      await shoot(`needs-you-${kind}`, "/flows", async (other) => {
        await readQuestion(await findQuestion(other, run), kind);
        await main(other).locator("[data-question]").evaluate((heading) => heading.scrollIntoView({ block: "center" }));
      });
    }
    const word = `${choice[0].toUpperCase()}${choice.slice(1)}`;
    let button = card.getByRole("button", { name: word, exact: true });
    if (note) {
      await button.click();
      await card.getByLabel("What should change?").fill(note);
      button = card.getByRole("button", { name: "Send it back" });
    }
    const ms = await press(button, { address: "^/flows$", text: `You answered “${word}”` });
    check(`${run.flow}: an answer shows at once`, ms <= atOnce, `${choice}, ${ms} ms`);
    const next = main(page).locator("[data-question]").or(main(page).getByText("Nothing needs you")).or(main(page).getByRole("heading", { name: "Plans to decide" }));
    await next.first().waitFor();
    check(`${run.flow}: after an answer the next question shows, or that there is none`, (await question(page, run.id).count()) === 0, await next.first().innerText());
    const [ask] = run.asks;
    const answered = await until(`Storing the answer to ${run.id}`, 60_000, async () => {
      const now = await runOf(run.id);
      return now.steps.find((step) => step.id === ask.wait)?.answer;
    });
    check(`${run.flow}: the answer is stored as that of the person`, answered.by === "you" && answered.choice === choice && (answered.note ?? "") === (note ?? ""), JSON.stringify(answered));
    await page.goto(`${site}/flows/${run.id}`);
  }

  // The page of the run stays open, and is never loaded again while the run goes on.
  async function follow(page, kind, id, answers = []) {
    let last = "";
    return until(`The end of ${id}`, RUN_MS, async () => {
      const run = await runOf(id);
      const word = wordOf(run);
      if (word !== last) {
        const at = `${run.flow} ${id}: ${word}${run.now.length ? `, ${run.now.join(", ")}` : ""}`;
        console.log(at);
        const shown = await says(page, word).waitFor({ timeout: 20_000 }).then(() => true, () => false);
        // It is only late if the run is still there.
        if (!shown && wordOf(await runOf(id)) !== word) return null;
        check(`${run.flow}: the open page says "${word}" by itself`, shown);
        last = word;
        await shootRun(kind, run, word);
      }
      if (FINAL.includes(run.state)) return run;
      if (run.plans.length) throw new Error(`${id} waits for a plan, which no check expects`);
      if (run.asks.length) {
        const given = answers.shift();
        if (!given) throw new Error(`${id} asks more than expected: ${run.asks[0].ask}`);
        await answer(page, kind, run, given);
        last = "";
      }
      return null;
    });
  }

  function ended(run, state) {
    if (run.state !== state) throw new Error(`${run.flow} ${run.id} ended as ${run.state}, and not ${state}: ${JSON.stringify(run.failure)}`);
    const all = run.steps;
    const open = all.filter((step) => !ENDED.includes(step.state));
    check(`${run.flow}: every step of an ended run says how it ended`, all.length > 0 && !open.length, `${all.length} steps${open.length ? `, open: ${open.map(({ label }) => label).join(", ")}` : ""}`);
    return run;
  }

  // A thread on this repository that pushes one commit to a branch of its own.
  async function push(projectId, name, work) {
    const id = `thr_${randomUUID().replaceAll("-", "")}`;
    const response = await send("/threads", { id, projectId, model: "sonnet", attachments: [], message: `Browser check ${nonce} ${name}: ${work}` });
    if (!response.ok) throw new Error(`The thread ${name} was not stored: ${response.status}`);
    threads.add(id);
    return until(`The commit of ${id}`, THREAD_MS, async () => {
      const [{ pushed }, view] = await Promise.all([viewOf("/recipes/start"), viewOf(`/threads/${id}`)]);
      if (["failed", "canceled"].includes(view?.thread.state)) throw new Error(`${id} ended as ${view.thread.state}`);
      return pushed.find(({ thread }) => thread === id);
    });
  }

  const more = (card) => card.locator("summary", { hasText: "More choices" }).click();

  const onScreen = {
    async onePr(page, { base }) {
      const id = await start(page, RUNS.onePr, async (card) => {
        await card.getByLabel("What should change?").fill(RUNS.onePr.asked);
        await more(card);
        await card.getByLabel("Branch it goes to").fill(base);
      });
      const run = ended(await follow(page, "one-pr", id, [{ choice: "change", note: SENT_BACK }, { choice: "merge" }]), "done");
      const labels = run.steps.map(({ label }) => label);
      check("One pull request: sent back once, then merged", run.steps.some(({ id, state }) => id === "change/merge-pr" && state === "done") && labels.some((label) => label.startsWith("Work on what came back")), labels.join(", "));
    },
    async pictures(page, { base, change }) {
      const id = await start(page, RUNS.pictures, async (card) => {
        await choose(card, "Thread with the change", change.title);
        check("Before and after pictures: a thread gives its branch and commit, so nobody copies them", (await card.getByLabel("Commit to show").count()) === 0);
        await card.getByLabel("Page to photograph").fill("/sign-in");
        await more(card);
        const title = card.getByLabel("Title of the pull request");
        await title.fill(RUNS.pictures.asked);
        await card.getByLabel("Branch it goes to").fill(base);
        await card.getByLabel("Command that prepares the app").fill("npm ci --ignore-scripts --no-audit --no-fund && npx turbo run build --filter=web^...");
        await card
          .getByLabel("Command that starts the app")
          .fill("cd apps/web && npx next dev");
      });
      const run = ended(await follow(page, "pictures", id, [{ choice: "open" }]), "done");
      check("Before and after pictures: the pull request was opened", run.steps.some(({ pullRequest }) => pullRequest));
    },
    // The plan is written in the database, so no machine starts for it. Everything after that is real.
    async plan(page) {
      const direct = await query("select p.deliver_to_default from public.projects p join public.people u on u.user_id = p.owner_id where u.email = :'e2e' and p.repository = :'repository';", { e2e: E2E, repository: REPOSITORY });
      if (direct !== "f") throw new Error("The project of the e2e user delivers to main, and this check must not");
      const thread = await make(PLAN, proposing({
        title: PLAN,
        plan_type: "feature",
        identity: { thread_id: "check", plan_version: 1 },
        goal: { summary: "Two packages have a short description and a list of them", out_of_scope: "Every other file" },
        diagram: { layout: "dependency-graph", claim: "The list comes after both descriptions", nodes: [{ id: "a", label: "Descriptions", kind: "new" }, { id: "b", label: "List", kind: "new" }], edges: [["a", "b"]] },
        steps: [
          describing("git"),
          describing("ui"),
          { title: "List them", changes: "Creates docs/packages/README.md with a link to each of the two files", check: "Both links work", after: [1, 2], simple: true },
          { title: "Look at the result", changes: null, check: "The branch has the three files and no other change", after: [3] },
        ],
        risks: [], questions: [],
      }));
      const address = `/plans/${thread}`;
      await shoot("plan-to-decide", address, (other) => main(other).getByRole("button", { name: "Approve, run as a flow" }).scrollIntoViewIfNeeded());
      await page.goto(`${site}${address}`);
      await main(page).getByRole("button", { name: "Approve, run as a flow" }).click();
      const preview = main(page).getByRole("region", { name: "The flow that will run" });
      await preview.getByText(RUNS.plan.recipe).waitFor();
      check("The flow of a plan shows the model of each step before it starts", (await preview.getByRole("button", { name: /^Model of / }).count()) === 6);
      await main(page).getByRole("button", { name: "Approve and start the flow" }).click();
      await page.waitForURL(/\/flows\/run_/, { timeout: 60_000 });
      const id = new URL(page.url()).pathname.split("/").at(-1);
      runs.add(id);
      const run = ended(await follow(page, "plan", id), "done");
      const from = (step) => run.lines.filter((line) => line.to === step).map((line) => line.from).sort().join();
      check("The flow of a plan tries what its checks need before any step works", from("ready/try") === "" && from("stream-1/work") === "ready/try" && from("stream-2/work") === "ready/try", JSON.stringify(run.lines));
      check("The flow of a plan has its steps in the order of the plan", from("stream-3/work") === "stream-1/work,stream-2/work", JSON.stringify(run.lines));
      check("The flow of a plan was reviewed before its pull request", from("propose/open-pr").includes("review/review"), from("propose/open-pr"));
      check("The steps of a plan were put together without an agent", run.steps.some(({ id, threadId }) => id === "integrate/combine" && !threadId) && !run.steps.some(({ id, threadId }) => id === "integrate/merge" && threadId));
      check("The flow of a plan opened its pull request", run.steps.some(({ pullRequest }) => pullRequest));
      check("The thread of a plan that runs as a flow is done", (await viewOf(`/threads/${thread}`)).thread.state === "done");
      const linked = (other) => main(other).locator(`a[href="/flows/${id}"]`).waitFor().then(() => true, () => false);
      await page.goto(`${site}${address}`);
      check("The plan links to its run in Flows", await linked(page));
      await shoot("plan-with-run", address, linked);
    },
    async fails(page, { base }) {
      const id = await start(page, RUNS.fails, async (card) => {
        await card.getByLabel("What should change?").fill(RUNS.fails.asked);
        await more(card);
        await card.getByLabel("Branch it goes to").fill(base);
      });
      ended(await follow(page, "failed", id), "failed");
    },
  };

  // Every time, because one plan that cannot be drawn would take the whole list with it.
  async function openPlans() {
    const listed = (page) => main(page).getByRole("table", { name: "Plans" }).getByRole("cell").first().waitFor().then(() => true, () => false);
    const page = await openOn(false, "/plans");
    check("Plans lists every plan", await listed(page), (await main(page).innerText()).slice(0, 120));
    await page.context().close();
    await shoot("plans", "/plans", listed);
  }

  // Started and canceled every time: it costs a machine for a moment, and shows a run that is not over yet.
  async function cancelOne() {
    const page = await openOn(true, "/flows");
    const id = await start(page, RUNS.onePr, (card) => card.getByLabel("What should change?").fill(`Browser check ${nonce}: run "sleep 280" with Bash, then say done. Change nothing.`));
    const running = await until(`Work on ${id}`, THREAD_MS, async () => {
      const run = await runOf(id);
      if (FINAL.includes(run.state)) throw new Error(`${id} ended before it was canceled: ${run.state}`);
      return run.steps.some(({ state }) => state === "running") && run;
    });
    await says(page, "Running").waitFor();
    await shootRun("canceled", running, "Running");
    const ms = await press(main(page).getByRole("button", { name: "Cancel flow" }), { address: "^/flows/run_", text: "Canceled" });
    check("A canceled run says so at once", ms <= atOnce, `${ms} ms`);
    const run = await until(`Canceling ${id}`, 60_000, async () => {
      const now = await runOf(id);
      return FINAL.includes(now.state) && now;
    });
    ended(run, "canceled");
    const states = await Promise.all(run.steps.flatMap(({ threadId }) => (threadId ? [viewOf(`/threads/${threadId}`)] : [])));
    check("A canceled run ends its threads", states.length > 0 && states.every((view) => view?.thread.state === "canceled"), states.map((view) => view?.thread.state).join(", "));
    await page.reload();
    await says(page, "Canceled").waitFor();
    await shootRun("canceled", run, "Canceled");
    await page.context().close();
  }

  // What a run that ended shows, also one of an earlier check.
  async function readEnded(name, run) {
    const page = await openOn(false, `/flows/${run.id}`);
    await main(page).getByRole("list", { name: "Steps" }).waitFor();
    const text = await main(page).innerText();
    const steps = run.steps;
    if (name === "fails") {
      const said = await main(page).getByRole("alert").or(main(page).getByText(/^It failed at/)).first().innerText();
      check("The step that failed is chosen when the page opens", (await node(page, "change/implement").getAttribute("aria-pressed")) === "true");
      check("A failed run names its step and says why in plain words", text.includes("It failed at “Make the change”") && !/thr_|Error:|undefined/.test(run.failure?.reason ?? "thr_"), `${said} ${run.failure?.reason}`);
    }
    if (name === "plan") {
      const from = run.lines.filter((line) => line.to === "stream-3/work").map((line) => line.from);
      check("A step that waits for several has a line from each", ["stream-1/work", "stream-2/work"].every((id) => from.includes(id)), from.join(" + "));
      const leftOf = async (id) => (await node(page, id).boundingBox()).x;
      const [one, other, after] = await Promise.all(["stream-1/work", "stream-2/work", "stream-3/work"].map(leftOf));
      check("Steps that ran at the same time share a column, and what comes after them is to its right", Math.abs(one - other) < 1 && after > one, [one, other, after].map(Math.round).join(", "));
      await main(page).getByRole("button", { name: "Code", exact: true }).click();
      const code = await main(page).getByRole("figure").innerText();
      check("The code of a run is the version it used", code.includes(`version ${run.version}`) && code.includes("export default"), code.slice(0, 80));
      await main(page).getByRole("button", { name: "Steps", exact: true }).click();
    }
    if (name === "pictures") {
      await pressStep(page, run.steps.find((step) => step.pictures.length).id);
      await main(page).getByRole("list", { name: /^Pictures of/ }).getByRole("button").first().click();
      const viewer = page.getByRole("dialog");
      const image = viewer.locator("img");
      await image.evaluate((element) => element.decode());
      const { hostname } = new URL(await image.getAttribute("src"));
      check("A step opens its pictures over the page, from where they are stored", hostname.endsWith(".amazonaws.com"), hostname);
      await page.keyboard.press("Escape");
      await viewer.waitFor({ state: "detached" });
    }
    const own = steps.flatMap(({ threadId }) => (threadId ? [`/threads/${threadId}`] : []));
    const links = [];
    for (const { id, threadId } of steps) {
      if (!threadId) continue;
      await pressStep(page, id);
      links.push(await main(page).getByRole("link", { name: "Open thread", exact: true }).getAttribute("href"));
    }
    check(`${run.flow}, ${run.state}: each step with a thread opens it`, own.join() === links.join(), `${links.length} links for ${own.length} steps`);
    await page.context().close();
    await shootRun(name === "fails" ? "failed" : run.recipe, run, WORDS[run.state]);
  }

  // Questions are rare, so the screen gets two that were answered before, as if they were open. What it sends goes nowhere.
  async function rehearse(answered) {
    const waiting = answered.map((run) => {
      const steps = run.steps;
      const commit = steps.findLast((step) => step.commit)?.commit ?? "0".repeat(40);
      const pullRequest = steps.find((step) => step.pullRequest)?.pullRequest ?? null;
      const pictures = steps.findLast((step) => step.pictures.length)?.pictures ?? [];
      const own = run.recipe === "one-pr";
      const summary = { ...run };
      delete summary.steps;
      delete summary.cost;
      return {
        ...summary, state: "waiting", failure: null,
        asks: [{
          wait: own ? "change/review-9" : "evidence/review-9",
          ask: own ? `Merge ${pullRequest?.url} at ${commit}?` : `Open the pull request for ${commit}?`,
          waitsFor: "you",
          choices: own ? ["merge", "change", "leave open"] : ["open", "change", "stop"],
          noteFor: ["change"], shownSha256: null, pictures,
          // The one that waits longest is open, and that is the one with the pictures.
          since: own ? new Date().toISOString() : run.updatedAt, pullRequest: own ? pullRequest : null,
          said: "The sentence is there.", commit,
        }],
      };
    });
    const changes = {
      url: "https://github.com/Facundo-Barbera/anvil",
      files: [{ filename: "apps/web/app/not-found.tsx", status: "modified", additions: 1, deletions: 1, patch: "@@ -8,3 +8,3 @@ export default function NotFound() {\n   <EmptyState\n-    title=\"There is nothing here\"\n+    title=\"There is nothing here. The address may have a mistake, or the thread may belong to somebody else\"" }],
    };
    const pretend = async (page) => {
      let left = waiting;
      await page.route(/\/api\/recipes(\/run_[0-9a-f]+(\/changes)?)?$/, (route) => {
        const { pathname } = new URL(route.request().url());
        if (route.request().method() === "POST") {
          left = left.filter(({ id }) => !pathname.includes(id));
          return route.fulfill({ json: {} });
        }
        if (pathname.endsWith("/changes")) return route.fulfill({ json: changes });
        return pathname === "/api/recipes" ? route.fulfill({ json: left }) : route.continue();
      });
      await page.goto(`${site}/flows`);
      await main(page).locator("[data-question]").waitFor();
      await tab(page, /^Needs you/);
    };
    const seen = /** @type {{ count: number, ms: number }[]} */ (await shoot("needs-you-rehearsed", "/threads", pretend));
    check("The question shows its pictures at 1440x900 and 393x852, rehearsed", seen.length === 2 && seen.every(({ count }) => count === 6), seen.map(({ count, ms }) => `${count} after ${ms} ms`).join(", "));
    for (const small of [false, true]) {
      const size = small ? "393x852" : "1440x900";
      const page = await openOn(small, "/threads");
      await pretend(page);
      const owed = page.locator('nav[aria-label=Pages] a[href="/flows"]');
      if (!small) check("The sidebar says how many answers are owed", /\b2\b/.test(await owed.first().innerText()), (await owed.first().innerText()).replace(/\s+/g, " "));
      for (const left of [1, 0]) {
        const before = await main(page).locator("[data-question]").innerText();
        const first = main(page).getByRole("group", { name: "Your answer" }).getByRole("button").first();
        const word = (await first.innerText()).trim();
        const ms = await press(first, { address: "^/flows$", text: `You answered “${word}” to: ${before.trim()}` });
        await (left ? main(page).locator("[data-question]").filter({ hasNotText: before }) : main(page).getByText("Nothing needs you")).waitFor();
        check(`After an answer ${left ? "the next question shows" : "nothing is left"} at ${size}, rehearsed`, ms <= atOnce, `${ms} ms`);
      }
      await page.context().close();
    }
  }

  async function turnOffAndOn() {
    // The one that starts by itself after another. Every other flow has nothing to turn on.
    const title = "Land the queue";
    const page = await openOn(false, "/flows");
    await tab(page, "Start");
    const card = main(page).getByRole("region", { name: title, exact: true });
    const button = (name) => card.getByRole("button", { name: `${name}: ${title}`, exact: true });
    const flip = async (name) => {
      const [stored] = await Promise.all([
        page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/recipes"),
        button(name).click(),
      ]);
      return stored.status();
    };
    await button("Turn on").or(button("Turn off")).waitFor();
    if (await button("Turn on").count()) await flip("Turn on");
    for (const [name, says] of [["Turn off", "Off for"], ["Turn on", "On for"]]) {
      const status = await flip(name);
      await card.getByText(says).waitFor();
      await page.reload();
      await tab(page, "Start");
      check(`${name} works on the screen and stays`, status === 200 && (await card.getByText(says).waitFor().then(() => true, () => false)));
    }
    await page.context().close();
  }

  async function audited() {
    const page = await openOn(false, "/settings/audit");
    const found = await main(page).getByText("You answered a flow").first().waitFor().then(() => true, () => false);
    check("The audit log says who answered", found);
    await page.context().close();
  }

  // Closes the runs, then deletes what they pushed with the recipe for that. Their machines are stopped with all others.
  async function cleanUp(projectId) {
    const branches = new Set([...threads].map((id) => `anvil/${id}`));
    const commits = [];
    for (const id of runs) {
      const run = await viewOf(`/recipes/${id}`);
      if (!run) continue;
      if (!FINAL.includes(run.state)) await send(`/recipes/${id}`, { action: "cancel" });
      for (const { threadId, commit } of run.steps) {
        if (threadId) branches.add(`anvil/${threadId}`);
        if (commit) commits.push(commit);
      }
    }
    const present = execFileSync("git", ["ls-remote", "--heads", "origin"], { encoding: "utf8" });
    const left = present
      .split("\n")
      .map((line) => line.split("refs/heads/")[1])
      .filter((name) => branches.has(name) || (/^anvil-(staging|work)\//.test(name ?? "") && commits.some((commit) => commit.startsWith(name.split("/")[1].slice(0, 12)))));
    if (left.length) {
      const id = `run_${randomUUID().replaceAll("-", "")}`;
      // With the same id it starts once, however often it is asked. Only 200 and 409 are final, as for the pages of anvil.
      const { status } = await until(`Starting ${id}`, 60_000, async () => {
        const answered = await send("/recipes", { action: "start", id, projectId, recipe: "tidy", inputs: { branches: left } });
        if ([200, 409].includes(answered.status)) return answered;
        console.log(`::warning::anvil did not start ${id}: ${answered.status} at ${new Date().toISOString()}`);
        return null;
      });
      const run = await until(`Deleting the branches with ${id}, started with ${status}`, 5 * 60_000, async () => {
        const now = await viewOf(`/recipes/${id}`);
        return now && FINAL.includes(now.state) && now;
      });
      if (run.state !== "done") throw new Error(`${left.join(", ")} were not deleted: ${run.failure?.reason}`);
    }
    console.log(`Deleted ${left.length} branches of Flows: ${left.join(", ")}`);
  }

  const attempt = async (name, work) => {
    try {
      await work();
    } catch (error) {
      problems.push(`Flows, ${name}: ${/** @type {Error} */ (error).message.slice(0, 600)}`);
    }
  };

  const options = await viewOf("/recipes/start");
  const projectId = options?.projects[0]?.id;
  if (!projectId) return ["Flows: there is no project to start a run in"];
  try {
    const versions = Object.fromEntries(options.recipes.filter(({ id }) => options.projects[0].recipes.includes(id)).map(({ name, version }) => [name, version]));
    // Verify runs the same recipes as this user. Only a run that a person started was started on the screen.
    const passed = (known, { recipe, ends, asked }) => known.find((run) => run.by === "you" && run.recipe === recipe && run.version === versions[recipe] && run.state === ends && run.asked.includes(asked));
    const known = await viewOf("/recipes");
    const wanted = Object.keys(RUNS).filter((name) => !passed(known, RUNS[name]));
    console.log(wanted.length ? `Runs to start on the screen: ${wanted.join(", ")}` : "Every recipe ran on the screen with its current version");

    await attempt("turning a recipe off and on", turnOffAndOn);
    const live = async () => {
      if (!wanted.length) return;
      const [scratch, change] = await Promise.all([
        push(projectId, "scratch branch", "Create the file flows-check.md with this one line: A branch to check Flows on. Commit it."),
        wanted.includes("pictures")
          ? push(projectId, "front-end change", "On the sign-in page, apps/web/app/(plain)/sign-in/page.tsx, add one short sentence under the heading that says what anvil is. Use what packages/ui already has. Change nothing else, and commit it.")
          : null,
      ]);
      await Promise.all(
        wanted.map((name) =>
          attempt(name, async () => {
            const page = await openOn(name === "pictures", "/flows");
            await onScreen[name](page, { base: scratch.branch, change });
            await page.context().close();
          }),
        ),
      );
      if (wanted.includes("onePr") || wanted.includes("pictures")) await attempt("the audit log", audited);
    };
    await Promise.all([attempt("the runs", live), attempt("canceling", cancelOne), attempt("the list of plans", openPlans)]);

    const now = await viewOf("/recipes");
    const ends = {};
    for (const name of Object.keys(RUNS)) {
      const found = passed(now, RUNS[name]);
      if (!found) continue;
      ends[name] = await viewOf(`/recipes/${found.id}`);
      await attempt(`reading ${name}`, () => readEnded(name, ends[name]));
    }
    const answered = [ends.onePr, ends.pictures].filter(Boolean);
    if (answered.length === 2) await attempt("answering", () => rehearse(answered));
    await attempt("the pictures of Runs", () =>
      shoot("runs", "/flows", async (page) => {
        await tab(page, "Runs");
        await main(page).getByRole("heading", { name: "Ended" }).waitFor();
      }));
    await attempt("the pictures of Start", () =>
      shoot("start", "/flows", async (page) => {
        await tab(page, "Start");
        await main(page).getByRole("button", { name: "Set up and start: One pull request" }).waitFor();
        await main(page).getByRole("button", { name: "Set up and start: One pull request" }).click();
      }));
    await attempt("the pictures of a script", () =>
      shoot("script", "/flows", async (page) => {
        await tab(page, "Start");
        const card = main(page).getByRole("region", { name: "One pull request", exact: true });
        await card.getByRole("button", { name: "Script: One pull request" }).click();
        await card.getByRole("button", { name: `Version: ${versions["one-pr"]}, latest` }).waitFor();
        await card.getByRole("button", { name: "Edit", exact: true }).click();
        await card.getByRole("textbox").waitFor();
        await card.evaluate((element) => element.scrollIntoView({ block: "start" }));
      }));
  } catch (error) {
    problems.push(`Flows: ${/** @type {Error} */ (error).message}`);
  } finally {
    await attempt("cleaning up", () => cleanUp(projectId));
  }
  return problems;
}
