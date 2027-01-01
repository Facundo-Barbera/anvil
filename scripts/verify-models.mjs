// Starts work with a model of its own in each way a bot can, and reads what every call used back from the database.
// Fast mode is only refused here, because it is paid with usage credits.
import { call, expect, FINAL, LOOK_MS, pause, publish, sql } from "./production.mjs";

const READY = "Answer only with: ready. Use no tools.";
const PATIENCE_MS = 20 * 60_000;

// Turn, model and effort of the calls that the agent of a thread made. Its helpers do not say their effort.
export const usedBy = (id) =>
  sql(
    `select string_agg(distinct dense || ' ' || model || ' ' || effort, ', ' order by dense || ' ' || model || ' ' || effort)
     from (select dense_rank() over (order by state_version) as dense, model, effort from public.model_calls
       where thread_id = :'id' and kind = 'call' and effort is not null) c;`,
    { id },
  );

export function expectUsed(id, wanted) {
  const used = usedBy(id);
  expect(used === wanted, `${id}: the calls used ${used || "nothing"}, and not ${wanted}`);
  return `Thread ${id}: ${used}`;
}

async function ownStep() {
  const recipe = `anvil check models ${Date.now()}`;
  const source = `export default {
  title: "Check of anvil",
  description: "One thread names its model, and the other does not.",
  jobs: {
    named: { run: ({ thread }) => thread("say", { access: "none", model: "opus", effort: "low", prompt: "${READY}" }) },
    unnamed: { run: ({ thread }) => thread("say", { access: "none", prompt: "${READY}" }) },
  },
};`;
  await call("save_recipe", { recipe, project: "anvil", source });
  const { recipe_run_id: id } = await call("start_recipe", { project: "anvil", recipe, inputs: {}, model: "sonnet", effort: "high", follow: false });
  try {
    for (const started = Date.now(); ; await pause(LOOK_MS)) {
      const state = sql("select state from public.recipe_runs where id = :'id';", { id });
      if (FINAL.includes(state)) break;
      expect(Date.now() - started < PATIENCE_MS, `${id} did not finish in time`);
    }
    const run = (await call("status", { recipe_run_id: id })).recipe_runs[0];
    expect(run.state === "done", `${id} ended as ${run.state}: ${run.failure}`);
    const threadOf = (name) => run.records.find((record) => record.name === name).thread_id;
    return [`Run ${id}`, expectUsed(threadOf("named/say"), "1 claude-opus-5-6 low"), expectUsed(threadOf("unnamed/say"), "1 claude-sonnet-5-6 high")];
  } finally {
    const { state } = (await call("status", { recipe_run_id: id })).recipe_runs[0];
    if (!FINAL.includes(state)) await call("cancel", { recipe_run_id: id, reason: "The check ended" });
    await call("delete_recipe", { recipe, project: "anvil" });
  }
}

export async function checkModels({ rehearse, finished, look }) {
  const refusal = await call("create_thread", { prompt: READY, model: "opus", fast: true }).then(() => "nothing refused", ({ code }) => code);
  expect(refusal === "invalid_input", `Fast mode on Opus got ${refusal}`);

  const lines = [];
  const one = (title, more, then) =>
    rehearse(`Rehearsal: ${title}`, READY, async (id) => {
      await finished(id, look);
      lines.push(await then(id));
    }, more);
  const results = await Promise.allSettled([
    one("nobody chose a model, and then a message did", {}, async (id) => {
      expectUsed(id, "1 claude-opus-5-6 medium");
      await call("reply", { thread_id: id, message: READY, effort: "high" });
      await finished(id, look);
      return expectUsed(id, "1 claude-opus-5-6 medium, 2 claude-opus-5-6 high");
    }),
    one("Sonnet", { model: "sonnet" }, (id) => expectUsed(id, "1 claude-sonnet-5-6 medium")),
    one("Fable", { model: "fable", effort: "low" }, (id) => expectUsed(id, "1 claude-fable-5-2 low")),
    ownStep().then((said) => lines.push(...said)),
  ]);
  const problems = results.flatMap(({ reason }) => (reason ? [reason.message] : []));
  if (problems.length) throw new Error(problems.join("\n"));
  publish("Each thread, message and step used the model and effort it was asked for", lines.join("\n"));
}
