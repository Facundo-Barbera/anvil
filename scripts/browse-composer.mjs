// Uses the composer the way a person does: every shortcut, a text that was put away, a quote of an answer and of a plan,
// and messages that are taken back before and after the agent read them. Only the last part needs a machine, and it uses
// the thread that has one already.
import { finishing, make, proposing } from "./browse-places.mjs";
import { pause } from "./production.mjs";

const ANSWER = "Alpha comes first in this answer. Beta comes after it.";
const PHRASE = "Alpha comes first";
const GOAL = "The composer has a goal that can be quoted";
const READ_MS = 5 * 60_000;

const planOf = (title) => ({
  title,
  plan_type: "feature",
  identity: { thread_id: "check", plan_version: 1 },
  goal: { summary: GOAL, out_of_scope: "Everything else" },
  diagram: { layout: "dependency-graph", claim: "One comes after the other", nodes: [{ id: "a", label: "First", kind: "new" }, { id: "b", label: "Second", kind: "new" }], edges: [["a", "b"]] },
  steps: [{ title: "Look", changes: null, check: "It was looked at", after: [] }],
  risks: [],
  questions: [],
});

const composer = (page) => page.locator("textarea[data-composer]");
const shortcuts = (page) => page.getByRole("dialog", { name: "Keyboard shortcuts" });
const requests = (page, text) => page.getByRole("article", { name: "Request" }).filter({ hasText: text });
const waiting = (page, text) => page.getByRole("region", { name: "Not read yet" }).getByRole("article").filter({ hasText: text });

// Waits for a value to be what it should, and gives back what it was in the end.
async function becomes(read, right, patience = 10_000) {
  for (const from = Date.now(); ; await pause(100)) {
    const found = await read();
    if (right(found) || Date.now() - from > patience) return found;
  }
}

// Selects these words where they are shown, as a double click or a finger does.
const select = (page, words) =>
  page.evaluate((text) => {
    for (const area of document.querySelectorAll("[data-quotable]")) {
      const walker = /** @type {{ nextNode(): (Text & { parentElement: Element }) | null }} */ (document.createTreeWalker(area, NodeFilter.SHOW_TEXT));
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.data.indexOf(text);
        if (at < 0) continue;
        node.parentElement.scrollIntoView({ block: "center" });
        /** @type {Selection} */ (getSelection()).setBaseAndExtent(node, at, node, at + text.length);
        return;
      }
    }
    throw new Error(`Nothing to quote has the words ${text}`);
  }, words);

// In a review the same button starts a comment.
async function quote(page, words, button = "Quote") {
  await select(page, words);
  await page.getByRole("button", { name: button, exact: true }).click();
}

export async function useComposer({ open, check, shoot, misfits, site, headers, wide, narrow, nonce, works }) {
  const both = [wide, narrow];
  const name = (what) => `Browser check ${nonce} composer ${what}`;
  const answered = `/threads/${await make(name("answer"), finishing(ANSWER))}`;
  const planned = await make(name("plan"), proposing(planOf(name("plan"))));

  async function pressShortcuts() {
    const page = await open(wide, answered);
    await page.getByText(PHRASE).waitFor();
    const text = () => composer(page).inputValue();
    const isWriting = () => composer(page).evaluate((area) => area === document.activeElement);

    await page.keyboard.press("/");
    check("/ goes to the composer and writes nothing", (await becomes(isWriting, Boolean)) && (await text()) === "");
    await page.keyboard.type("n/?");
    check("Single letters are only letters while somebody writes", (await text()) === "n/?" && (await shortcuts(page).count()) === 0 && page.url().endsWith(answered), await text());
    await composer(page).fill("");
    await composer(page).blur();
    await page.keyboard.press("?");
    await shortcuts(page).waitFor();
    await shoot(page, "13-shortcuts", { sizes: both });
    await page.keyboard.press("n");
    check("A letter does nothing under the list of shortcuts", page.url().endsWith(answered));
    await page.keyboard.press("Escape");
    await shortcuts(page).waitFor({ state: "hidden" });
    check("? opens all shortcuts and Esc closes them", true);
    await page.keyboard.press("Control+k");
    await page.getByRole("combobox").fill("shortcuts");
    await page.keyboard.press("Enter");
    await shortcuts(page).waitFor();
    check("Ctrl+K also opens them", true);
    await page.goBack();
    await shortcuts(page).waitFor({ state: "hidden" });
    await page.getByRole("log").focus();
    await page.keyboard.press("n");
    await page.waitForURL(`${site}/threads`);
    await page.getByLabel("Ask for anything").waitFor();
    check("N opens a new thread and writes nothing", (await becomes(isWriting, Boolean)) && (await text()) === "", await text());
    await page.context().close();
  }

  async function putAway() {
    const page = await open(wide, answered);
    await page.getByText(PHRASE).waitFor();
    const text = () => composer(page).inputValue();
    const notes = page.getByRole("group", { name: "Text you put away" });
    await composer(page).fill("First\nsecond line");
    await page.keyboard.press("Control+s");
    await notes.waitFor();
    check("Ctrl+S empties the composer", (await text()) === "", await text());
    await page.reload();
    await notes.waitFor();
    await shoot(page, "13-put-away", { sizes: both });
    await composer(page).focus();
    await page.keyboard.press("Control+s");
    const back = await becomes(text, Boolean);
    check("Ctrl+S brings the text back after the page loads again", back === "First\nsecond line" && (await notes.count()) === 0, back);
    await composer(page).fill("");
    await page.context().close();
  }

  async function quoteBoth() {
    const page = await open(wide, answered);
    await page.getByText(PHRASE).waitFor();
    await composer(page).fill("Before");
    await select(page, PHRASE);
    await page.getByRole("button", { name: "Quote", exact: true }).waitFor();
    await shoot(page, "13-quote", { sizes: both });
    await quote(page, PHRASE);
    const said = await becomes(() => composer(page).inputValue(), (value) => value.includes(">"));
    check("A quote of an answer goes to the composer, after what was there", said === `Before\n\n> ${PHRASE}\n\n`, JSON.stringify(said));
    await composer(page).fill("");

    await page.goto(`${site}/plans/${planned}`);
    const note = page.getByLabel(/omment on the whole plan/);
    await note.waitFor();
    await quote(page, GOAL, "Comment");
    const comment = page.locator('textarea[data-comment="goal"]');
    const noted = await becomes(() => comment.inputValue(), Boolean);
    check("A quote of a plan that waits goes into a comment on its section", noted === `> ${GOAL}\n\n`, JSON.stringify(noted));
    await shoot(page, "13-quote-of-a-plan", { sizes: both });
    await page.goto(`${site}/threads/${planned}`);
    await page.getByText("waits for your approval").waitFor();
    await quote(page, "is ready");
    await page.waitForURL(`${site}/plans/${planned}`);
    const more = await becomes(() => note.inputValue(), (value) => value.includes("is ready"));
    check("A quote from the thread of that plan goes into the comment on the whole plan", more === "> is ready\n\n", JSON.stringify(more));
    const still = await comment.inputValue();
    check("The comment on the section is still there", still === noted, JSON.stringify(still));
    await page.context().close();
  }

  const remove = (id) =>
    fetch(`${site}/api${works}`, { method: "POST", headers, body: JSON.stringify({ action: "remove", message: id }) }).then((response) => response.json());

  async function takeBack() {
    const page = await open(wide, works);
    const area = page.getByRole("textbox", { name: /^(Ask for a follow-up|Write to Claude while it works)$/ });
    const write = async (text) => {
      await area.fill(text);
      await page.keyboard.press("Control+Enter");
    };
    const task = `Check ${nonce}: run "sleep 40" with Bash, then "sleep 5" as a separate command, then answer with one sentence that repeats every word in capitals that you were sent after this message.`;
    await write(task);
    await page.getByRole("log").getByRole("article", { name: "Request" }).filter({ hasText: task }).waitFor({ timeout: READ_MS });
    await page.getByText(/^Running/).last().waitFor({ timeout: READ_MS });

    await write("The word is PELICAN.");
    await write("The word is WALRUS.");
    await write("The word is OTTER.");
    for (const word of ["PELICAN", "WALRUS", "OTTER"]) await waiting(page, word).getByRole("button", { name: "Remove" }).waitFor();
    check("Messages that were not read are above the composer, and not in the conversation", (await page.getByRole("log").getByText("PELICAN").count()) === 0);
    await shoot(page, "13-not-read-yet", { sizes: both });
    // The worker holds them by now, so it has to take them back from the agent.
    await pause(6_000);
    await waiting(page, "PELICAN").getByRole("button", { name: "Remove" }).click();
    await waiting(page, "WALRUS").getByRole("button", { name: "Edit" }).click();
    await waiting(page, "PELICAN").waitFor({ state: "detached", timeout: 20_000 });
    check("A message is removed before the agent reads it", (await requests(page, "PELICAN").count()) === 0);
    const edited = await becomes(() => area.inputValue(), Boolean, 20_000);
    check("Edit brings a message back to the composer", edited === "The word is WALRUS.", edited);
    await area.fill("");

    const read = page.getByRole("log").getByRole("article", { name: "Request" }).filter({ hasText: "OTTER" });
    await read.waitFor({ timeout: READ_MS });
    const { thread } = await fetch(`${site}/api${works}`, { headers }).then((response) => response.json());
    const { answer } = await remove(thread.sent.find(({ message }) => message.includes("OTTER")).id);
    check("anvil says that a message was already read, and keeps it", answer === "read" && (await read.count()) === 1, answer);
    await page.locator("[data-fill] header").getByText("Done").waitFor({ timeout: READ_MS });
    const last = await page.getByRole("article", { name: "Claude" }).last().innerText();
    check("The agent only knows the message that stayed", last.includes("OTTER") && !/PELICAN|WALRUS/.test(last), last.slice(-300));

    await area.focus();
    await page.keyboard.press("ArrowUp");
    const recalled = await becomes(() => area.inputValue(), Boolean);
    check("Up in an empty composer recalls what was sent last", recalled === "The word is OTTER.", recalled);
    await area.fill("");
    await page.context().close();
  }

  async function onAPhone() {
    const page = await open(narrow, answered, { isMobile: true, hasTouch: true, deviceScaleFactor: 3 });
    await page.getByText(PHRASE).waitFor();
    await select(page, PHRASE);
    const button = page.getByRole("button", { name: "Quote", exact: true });
    await button.waitFor();
    const small = await misfits(page);
    check("What a finger needs is large enough while a quote is offered", small.length === 0, small.join("; "));
    await button.tap();
    const said = await becomes(() => composer(page).inputValue(), Boolean);
    check("A finger quotes too", said === `> ${PHRASE}\n\n`, JSON.stringify(said));
    await page.context().close();
  }

  const problems = [];
  // Each has a page and a browser context of its own.
  await Promise.all(
    [pressShortcuts, putAway, quoteBoth, onAPhone, ...(works ? [takeBack] : [])].map((work) =>
      work().catch((error) => void problems.push(`The composer, ${work.name}: ${error.message}`)),
    ),
  );
  return problems;
}
