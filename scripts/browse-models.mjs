// Chooses the model of a project in Settings, and sends a thread from the composer without choosing. It starts no machine:
// the database knows its words. What each model really used is checked in verify-models.mjs.
import { E2E, pause, query, REPOSITORY } from "./production.mjs";

const ask = (text, variables) => query(text, { e2e: E2E, repository: REPOSITORY, ...variables });
const PROJECT = "p.repository = :'repository' and p.owner_id = (select user_id from public.people where email = :'e2e')";

const forget = () => ask(`update public.projects p set agent = null, model = null, effort = null, fast = null where ${PROJECT};`);
const chosen = () => ask(`select concat_ws(' ', p.agent, p.model, p.effort, p.fast) from public.projects p where ${PROJECT};`);

// What is asked for is stored a moment after it shows.
async function until(read, wanted) {
  for (const from = Date.now(); ; await pause(500)) {
    const found = await read();
    if (found === wanted || Date.now() - from > 10_000) return found;
  }
}

// For what does not test the default. `inside` has the picker, and the menu opens over the page and stays open.
export async function chooseSonnet(page, inside = page) {
  await inside.getByRole("button", { name: /^Model: / }).click();
  await page.getByRole("menuitemradio", { name: /^Sonnet/ }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("menu").waitFor({ state: "detached" });
  await inside.getByRole("button", { name: /^Model: Sonnet/ }).waitFor();
}

export async function useModels({ open, check, shoot, wide, nonce }) {
  const name = await ask(`select p.name from public.projects p where ${PROJECT};`);
  await forget();
  const page = await open(wide, "/settings/claude");
  try {
    const button = page.getByRole("button", { name: new RegExp(`^Agent and model of ${name}: `) });
    await button.waitFor();
    const first = await button.getAttribute("aria-label");
    check("A project without a choice shows Opus in medium", first.endsWith(": Opus 5.6, medium"), first);
    await button.click();
    await page.getByRole("menuitemradio", { name: "OpenCode", exact: true }).click();
    const other = await until(chosen, "opencode f");
    check("A project can choose OpenCode", other === "opencode f", other);
    await page.getByRole("menuitemradio", { name: "Claude", exact: true }).click();
    const fast = page.getByRole("menuitemcheckbox", { name: /^Fast mode/ });
    check("Fast mode is not available for Opus", (await fast.getAttribute("aria-disabled")) === "true", await fast.innerText());
    await shoot(page, "12-models");
    const mythos = page.getByRole("menuitemradio", { name: /^Mythos/ });
    check("Mythos can be chosen", (await mythos.count()) === 1 && (await mythos.getAttribute("aria-disabled")) !== "true");
    await page.getByRole("menuitemradio", { name: /^Fable/ }).click();
    const said = await fast.innerText();
    check("Fast mode of Fable says that it takes usage credits before it is on", said.includes("usage credits") && (await fast.getAttribute("aria-checked")) === "false", said);
    await page.getByRole("menuitemradio", { name: /^Sonnet/ }).click();
    await page.getByRole("menuitemradio", { name: "low", exact: true }).click();
    const stored = await until(chosen, "claude sonnet low f");
    check("The model of the project is stored", stored === "claude sonnet low f", stored);
    await page.keyboard.press("Escape");

    await page.goto(new URL("/threads", page.url()).href);
    await page.getByRole("button", { name: /^Project:/ }).click();
    await page.getByRole("menuitemradio", { name, exact: true }).click();
    const shown = await page.getByRole("button", { name: /^Model: / }).getAttribute("aria-label");
    check("The composer shows the model of the project", shown === "Model: Sonnet 5.6, low", shown);
    const prompt = `Browser check ${nonce} without a machine: the model of the project, run "sleep 280" with Bash, then say done.`;
    await page.getByLabel("Ask for anything").fill(prompt);
    await page.getByRole("button", { name: "Send" }).click();
    const thread = await until(() => ask("select concat_ws(' ', model, effort, fast) from public.threads where prompt = :'prompt';", { prompt }), "sonnet low f");
    check("A new thread takes the model of its project", thread === "sonnet low f", thread);
  } finally {
    await page.context().close();
    await forget();
  }
}
