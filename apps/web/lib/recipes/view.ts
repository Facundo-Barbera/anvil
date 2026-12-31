import "server-only";
import { recipes, type InputMeta, type Outputs } from "@anvil/recipes";
import { z } from "zod";
import { e2e } from "@/lib/access";
import { directory } from "@/lib/delegation/sources";
import { threadCosts } from "@/lib/machines/owner";
import { connection } from "@/lib/router/server";
import type { Owner } from "@/lib/session";
import { adminClient } from "@/lib/supabase/admin";
import { shortTitle } from "@/lib/threads/title";
import { activeRecipes, answerWait, call, findRecipe, RecipeError, setActive, startRun, stepId, type RecipeRun } from "./runs";
import { answererOf, commitOf, failedStepOf, isOpen, picturesOf, plainFailure, pullRequestOf, stepsOf, titleOf, type JoinedRecord } from "./steps";

type Row = RecipeRun & { project: { name: string; repository: string | null }; client: { name: string } | null };

const runsOf = ({ id }: Owner) =>
  adminClient()
    .from("recipe_runs")
    .select("*, project:projects(name, repository), client:clients(name)")
    .eq("owner_id", id);

async function joinedRecords(runIds: string[]) {
  if (!runIds.length) return [];
  const { data, error } = await adminClient()
    .from("recipe_records")
    .select("*, thread:threads(state, waiting_for)")
    .in("run_id", runIds)
    .order("created_at")
    .returns<JoinedRecord[]>();
  if (error) throw new Error(`Loading the records of the runs failed: ${error.code}`);
  return data;
}

// What a run was asked, in the words of whoever asked. A recipe that changed since may not read old inputs.
function askedOf(run: RecipeRun) {
  const recipe = findRecipe(run.recipe);
  const inputs = recipe?.version === run.version ? recipe.input.safeParse(run.inputs) : null;
  return inputs?.success ? recipe!.asked(inputs.data) : String(run.inputs.request ?? run.inputs.spec ?? run.inputs.title ?? run.recipe);
}

const starterOf = (run: Row) => (run.client_id === null ? "you" : (run.client?.name ?? "an unknown bot"));

function asksOf(run: Row, records: JoinedRecord[]) {
  if (!isOpen(run)) return [];
  const results = records.flatMap(({ result }) => result ?? []);
  return records.flatMap((record) => {
    const { options } = record;
    if (record.state !== "pending" || !("ask" in options)) return [];
    return [
      {
        wait: stepId(record),
        ask: options.ask,
        waitsFor: answererOf(options, starterOf(run)),
        choices: options.choices,
        noteFor: options.note_for ?? [],
        shownSha256: options.shown_sha256 ?? null,
        pictures: picturesOf(options.show),
        since: record.created_at,
        pullRequest: results.map(({ outputs }) => pullRequestOf(outputs)).findLast(Boolean) ?? null,
        // What the last thread wrote about its work.
        said: results.findLast(({ response, artifacts }) => response && !artifacts.some(({ type }) => type.startsWith("image/")))?.response ?? null,
        commit: headOf(run, records),
      },
    ];
  });
}

// The last commit a run is about: what its threads pushed, or what it was given.
const headOf = (run: RecipeRun, records: JoinedRecord[]) =>
  records.map(({ result }) => (result?.thread_id ? commitOf(result.outputs) : null)).findLast(Boolean) ?? commitOf(run.inputs);

function present(run: Row, records: JoinedRecord[]) {
  const recipe = findRecipe(run.recipe);
  const asked = askedOf(run);
  const failedStep = failedStepOf(run, records);
  const now = isOpen(run) ? records.filter(({ state }) => state === "pending") : [];
  return {
    id: run.id,
    recipe: run.recipe,
    version: run.version,
    flow: recipe?.title ?? run.recipe,
    // The first of several parts names them all.
    title: shortTitle(asked.replace(/^1\. /, "")),
    asked,
    state: run.state,
    projectName: run.project.name,
    repository: run.project.repository,
    by: starterOf(run),
    createdAt: run.created_at,
    updatedAt: run.updated_at,
    now: now.map((record) => titleOf(recipe, stepId(record), now.length)),
    failure: run.failure && {
      step: failedStep && titleOf(recipe, failedStep, 1),
      reason: plainFailure(run.failure),
    },
    asks: asksOf(run, records),
    // Threads of the run that wait for a decision about their plan. They are answered where plans are.
    plans: now.flatMap(({ thread, thread_id }) => (thread?.waiting_for === "approval" && thread_id ? [thread_id] : [])),
  };
}

export type RunSummary = ReturnType<typeof present>;
export type Ask = RunSummary["asks"][number];

export async function listRuns(owner: Owner): Promise<RunSummary[]> {
  // Runs of checks are only in the list of the user of the checks. A link to one still opens it.
  const { data, error } = await runsOf(owner).eq("is_test", owner.email === e2e.email).order("created_at", { ascending: false }).returns<Row[]>();
  if (error) throw new Error(`Loading the runs failed: ${error.code}`);
  // What ended says enough by itself, except a run from before anvil stored where it failed.
  const looked = data.filter((run) => isOpen(run) || (run.state === "failed" && !run.failed_step));
  const records = Map.groupBy(await joinedRecords(looked.map(({ id }) => id)), ({ run_id }) => run_id);
  return data.map((run) => present(run, records.get(run.id) ?? []));
}

async function ownRun(owner: Owner, id: string) {
  const { data, error } = await runsOf(owner).eq("id", id).maybeSingle<Row>();
  if (error) throw new Error(`Loading the run failed: ${error.code}`);
  return data;
}

export async function getRun(owner: Owner, id: string) {
  const run = await ownRun(owner, id);
  if (!run) return null;
  const [records, bots] = await Promise.all([joinedRecords([id]), directory.bots()]);
  const threadIds = [...new Set(records.flatMap(({ thread_id }) => thread_id ?? []))];
  const costOf = await threadCosts(threadIds);
  const nameOf = (by: string) => (by === "owner" ? "you" : (bots.find((bot) => by === `bot ${bot.id}`)?.name ?? "a bot"));
  const steps = stepsOf({ run, recipe: findRecipe(run.recipe), records, by: starterOf(run), nameOf });
  // A thread that several steps continue costs once.
  const counted = new Set<string>();
  for (const step of steps.flat()) {
    if (!step.threadId || counted.has(step.threadId)) continue;
    counted.add(step.threadId);
    step.cost = costOf(step.threadId);
  }
  return { ...present(run, records), steps, cost: threadIds.reduce((total, thread) => total + costOf(thread), 0) };
}

export type RunView = NonNullable<Awaited<ReturnType<typeof getRun>>>;

const compared = z.object({
  html_url: z.string(),
  files: z
    .array(z.object({ filename: z.string(), status: z.string(), additions: z.int(), deletions: z.int(), patch: z.string().optional() }))
    .default([]),
});

// What the commit that a run asks about changes, against the branch it goes to.
export async function changesOf(owner: Owner, id: string) {
  const run = await ownRun(owner, id);
  const repositories = connection()?.repositories;
  if (!run?.project.repository || !repositories) return null;
  const { repository } = run.project;
  const records = await joinedRecords([id]);
  const commit = headOf(run, records);
  if (!commit) return null;
  const opened = records.map(({ result }) => result?.outputs.base).findLast((base) => typeof base === "string");
  const base = opened ?? run.inputs.base ?? ((await repositories.read(repository, "")) as { default_branch: string }).default_branch;
  const { html_url: url, files } = compared.parse(
    await repositories.read(repository, `/compare/${encodeURIComponent(String(base))}...${encodeURIComponent(commit)}`),
  );
  return { url, files };
}

export type Changes = NonNullable<Awaited<ReturnType<typeof changesOf>>>;

export async function answerRun(owner: Owner, id: string, { wait, choice, note, shown }: { wait: string; choice: string; note?: string; shown?: string }) {
  if (!(await ownRun(owner, id))) throw new RecipeError("not_found", "There is no such recipe run.");
  await answerWait({ runId: id, wait, outputs: { choice, ...(note ? { note } : {}) }, shown, clientId: null });
}

export async function cancelRun(owner: Owner, id: string) {
  const run = await ownRun(owner, id);
  if (!run) throw new RecipeError("not_found", "There is no such recipe run.");
  if (run.state !== "canceled") await call("cancel_recipe_run", { p_run_id: id, p_reason: "You canceled the flow" });
}

type Shape = { type?: string; enum?: string[]; default?: unknown; items?: Shape } & Partial<InputMeta>;

// The fields of a recipe come from its input. One without a title is not for people and keeps its default.
function fieldsOf(input: z.ZodType) {
  const { properties = {}, required = [] } = z.toJSONSchema(input, { io: "input" }) as { properties?: Record<string, Shape>; required?: string[] };
  return Object.entries(properties).flatMap(([name, { type, enum: options, default: preset, title, long, words, from, example }]) => {
    if (!title) return [];
    const kind = options ? "choice" : type === "array" ? "list" : type === "boolean" ? "switch" : type === "integer" ? "number" : "text";
    return [
      {
        name, kind, title, preset, example,
        long: long ?? false,
        from: from ?? null,
        required: required.includes(name),
        options: (options ?? []).map((value) => ({ value, label: words?.[value] ?? value })),
      } as const,
    ];
  });
}

const offered = recipes.map(({ name, version, title, description, input, steps }) => ({
  name, version, title, description,
  fields: fieldsOf(input),
  steps: steps.filter(({ sometimes }) => !sometimes).map(({ names }) => Object.entries(names).map(([id, label]) => ({ id, label }))),
}));

export type Offered = (typeof offered)[number];
export type InputField = Offered["fields"][number];

// Everything a person needs to start a run: the projects, which recipes are on in each one, and the threads that pushed
// something a recipe can work with.
export async function startOptions({ id, email }: Owner) {
  const [projects, pushed] = await Promise.all([
    directory.projects(),
    adminClient()
      .from("threads")
      .select("id, title, project_id, delivery:outputs->delivery")
      .eq("owner_id", id)
      .eq("is_test", email === e2e.email)
      .eq("outputs->delivery->>status", "published")
      .order("updated_at", { ascending: false })
      .returns<{ id: string; title: string; project_id: string | null; delivery: { branch: string; commit: string } }[]>(),
  ]);
  if (pushed.error) throw new Error(`Loading the pushed threads failed: ${pushed.error.code}`);
  const active = await activeRecipes(projects.map((project) => project.id));
  return {
    recipes: offered,
    projects: projects
      .filter(({ repository }) => repository)
      .map((project) => ({
        id: project.id,
        name: project.name,
        active: Object.fromEntries(active.filter(({ project_id }) => project_id === project.id).map(({ recipe, inputs }) => [recipe, inputs])),
      })),
    pushed: pushed.data.map(({ id: thread, title, project_id, delivery }) => ({
      thread, title: shortTitle(title), projectId: project_id, branch: delivery.branch, commit: delivery.commit,
    })),
  };
}

export type StartOptions = Awaited<ReturnType<typeof startOptions>>;

async function ownProject({ id }: Owner, projectId: string) {
  const { data, error } = await adminClient().from("projects").select("id").eq("id", projectId).eq("owner_id", id).maybeSingle();
  if (error) throw new Error(`Loading the project failed: ${error.code}`);
  if (!data) throw new RecipeError("not_found", "There is no such project.");
}

export async function turn(owner: Owner, projectId: string, recipe: string, on: boolean) {
  await ownProject(owner, projectId);
  if (!findRecipe(recipe)) throw new RecipeError("not_found", "There is no such recipe.");
  await setActive(projectId, recipe, on, {});
}

export async function startForPerson(owner: Owner, { id, projectId, recipe, inputs }: { id: string; projectId: string; recipe: string; inputs: Outputs }) {
  await ownProject(owner, projectId);
  try {
    await startRun({ clientId: null, projectId, recipe, inputs, idempotencyKey: id });
  } catch (error) {
    if (!(error instanceof RecipeError) || !error.issues.length) throw error;
    const fields = offered.find(({ name }) => name === recipe)?.fields;
    const problems = error.issues.map(({ path, message }) => `${fields?.find(({ name }) => name === path[0])?.title ?? String(path[0])}: ${message}`);
    throw new RecipeError("invalid_input", problems.join(". "));
  }
}
