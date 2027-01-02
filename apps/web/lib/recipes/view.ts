import "server-only";
import { nothing, sql, type Sql } from "@anvil/server/database/sql";
import { loadAccounts } from "@anvil/server/accounts/accounts";
import { defaultChoice, readChoice, type StoredChoice, type WantedModel } from "@anvil/protocol";
import type { Definition, Outputs } from "@anvil/recipes";
import { z } from "zod";
import { directory } from "@/lib/delegation/sources";
import { filesToView, type FilesToView } from "@/lib/files";
import { row, rows } from "@anvil/server/database/client";
import { connection } from "@anvil/server/router/server";
import type { Owner } from "@/lib/session";
import { shortTitle } from "@anvil/server/threads/title";
import { botLabel } from "@anvil/server/tokens/bot-name";
import { wake } from "@anvil/server/later";
import { activeRecipes, answerWait, call, joinedRecords, RecipeError, stepId, type RecipeRun } from "@anvil/server/recipes/runs";
import { answererOf, asRecorded, commitOf, failedStepOf, graphOf, isOpen, picturesOf, plainFailure, pullRequestOf, titleOf, type JoinedRecord } from "@anvil/server/recipes/steps";
import { costsOf } from "@anvil/server/recipes/costs";
import { declaredBy, deleteRecipe, findRecipe, recipesOf, saveRecipe, setActive, startRun, usableIn, versionOf, versionsOf, type StoredRecipe } from "@anvil/server/recipes/stored";

type Row = RecipeRun & { mark?: string; project: StoredChoice & { name: string; repository: string | null }; client: { name: string } | null };

const runsOf = ({ id }: Owner, more: Sql, mark = nothing) =>
  rows<Row>("Loading the runs", sql`
    select r.*, case when c.id is not null then json_build_object('name', c.name) end as client,
      json_build_object('name', p.name, 'repository', p.repository, 'agent', p.agent, 'model', p.model, 'effort', p.effort, 'fast', p.fast) as project ${mark}
    from recipe_runs r join projects p on p.id = r.project_id left join clients c on c.id = r.client_id
    where r.owner_id = ${id} and not hidden(r) ${more}`);

const starterOf = (run: Row) => (run.client_id === null ? "you" : (run.client ? botLabel(run.client.name) : "an unknown bot"));

function asksOf(run: Row, records: JoinedRecord[], files: FilesToView) {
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
        pictures: picturesOf(options.show, files.artifact),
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

// What says nothing to a person, with the word that takes its place unless that is already in front of it. A hash has 7 or
// more characters, with both digits and letters so that dates and words stay. Parts of longer ids are left alone.
const IDS: [string, RegExp][] = [
  ["branch", /(?:\b(branch|branches)\s+)?(?<![\w-])(?:origin\/)?anvil\/thr_[\w-]+/gi],
  ["thread", /(?:\b(threads?)\s+)?(?<![\w-])thr_\w+/gi],
  ["commit", /(?:\b(commits?)\s+)?(?<![\w-])(?=[a-f]*\d)(?=\d*[a-f])[0-9a-f]{7,40}(?![\w-])/gi],
];
// Several of them in a row are said once.
const SEVERAL = /\b(commit|branch|thread)(e?s)?(?:(?:,? and |, ?| )\1)+\b/gi;

// The first of several parts names them all. The hashes stay in what was asked, which the page of the run shows.
function readableTitle(asked: string, flow: string) {
  const plain = IDS.reduce((words, [name, id]) => words.replace(id, (_, said: string | undefined) => said ?? name), asked.replace(/^1\. /, "").replaceAll("`", ""));
  const title = shortTitle(plain.replace(SEVERAL, (_, name: string) => `${name}${name.toLowerCase() === "branch" ? "es" : "s"}`));
  return /^(?:commits?|branch|branches|threads?)$/i.test(title) ? flow : title;
}

// Errors of the engine and of GitHub, in words about what happened. Others are shown as they are.
const EXPLANATIONS: [RegExp, string | ((...found: string[]) => string)][] = [
  [/^The job does not declare (.+), which [\w-]+ needs$/, (_, missing) => `Recipe was missing the ${missing} GitHub ${missing.includes(",") ? "permissions" : "permission"}`],
  // What a job without an agent says first. See automate in helpers.ts of packages/recipes.
  [/^anvil\/(?:land|merge) of [0-9a-f]+ did not pass:\n/, ""],
  [/^(?:(?:main|master) did not take the commit: )?Update is not a fast forward\.?$/i, "Default branch moved before landing"],
  [/^(\S+) did not take the commit: Update is not a fast forward\.?$/i, "Branch $1 moved before landing"],
  [/^(\S+) did not take the commit: /, "Branch $1 did not accept the commit: "],
  [/Resource not accessible by integration/, "The GitHub App of anvil is not allowed to do this"],
  [/^CI (?:did not pass for [0-9a-f]+|of \S+ did not pass):/, "Checks on GitHub did not pass:"],
  [/^The script waits for something that never comes: .*$/, "The recipe waited for something that could never happen"],
  [/^There is no stored version (\d+) of .+$/, "Version $1 of this recipe is no longer stored"],
  [/^\S+ has no result$/, "A step ended without a result"],
];

const explained = (failure: string) =>
  EXPLANATIONS.reduce((words, [error, plain]) => words.replace(error, plain as string), plainFailure(failure));

// What kept a run from going on, in words. Others are shown as they are.
const HELD_UP: [RegExp, string][] = [
  // What the database and the library that asks it say without an answer in time, or without a connection.
  [/failed: *(?:undefined|57014|57P0\d|08\w{3}|53\w{3}|TypeError: fetch failed|the database did not answer|$)/, "the database did not answer"],
  [/^GitHub answered (?:403|404|429)\b/, "GitHub takes no more questions for now, because anvil asked too much"],
  [/^GitHub answered \d+/, "GitHub has a problem and did not answer"],
  [/^The GitHub action (?:failed|did not answer)$/, "the part of anvil that works with GitHub did not answer"],
  // What fetch says by itself, about GitHub or AWS.
  [/^(?:fetch failed|The operation was aborted due to timeout)$/, "a service outside of anvil did not answer"],
];

function heldUpOf({ advance_error: error, advance_failed_at: at }: Row) {
  if (!error || !at) return null;
  return { reason: HELD_UP.find(([said]) => said.test(error))?.[1] ?? plainFailure(error), at };
}

type Declared = ReturnType<Awaited<ReturnType<typeof declaredBy>>>;

function present(run: Row, declares: Declared, records: JoinedRecord[], files: FilesToView) {
  const recipe = declares && asRecorded(declares);
  const asked = run.asked ?? run.recipe;
  const failedStep = failedStepOf(run, records);
  const now = isOpen(run) ? records.filter(({ state }) => state === "pending") : [];
  return {
    id: run.id,
    recipe: run.recipe,
    version: run.version,
    flow: recipe?.title ?? run.recipe,
    title: readableTitle(asked, recipe?.title ?? run.recipe),
    asked,
    state: run.state,
    projectName: run.project.name,
    repository: run.project.repository,
    by: starterOf(run),
    createdAt: run.created_at,
    updatedAt: run.updated_at,
    // Nothing of it goes on, and a wait for GitHub cannot end.
    stuck: now.length > 0 && now.every(({ stuck }) => stuck),
    // Nothing of it makes progress. A thread that stands still says so itself.
    stalledSince: isOpen(run) ? (run.stalled_since ?? (now.every(({ thread }) => thread?.stalled_since) ? (now[0]?.thread?.stalled_since ?? null) : null)) : null,
    now: now.map((record) => titleOf(recipe, stepId(record), now.length)),
    failure: run.failure && {
      step: failedStep && titleOf(recipe, failedStep, 1),
      reason: explained(run.failure),
    },
    // Why it stands still although nobody has to do anything.
    heldUp: isOpen(run) ? heldUpOf(run) : null,
    asks: asksOf(run, records, files),
    // Threads of the run that wait for a decision about their plan. They are answered where plans are.
    plans: now.flatMap(({ thread, thread_id }) => (thread?.waiting_for === "approval" && thread_id ? [thread_id] : [])),
  };
}

// A later run for the same request, so that an old failure does not look like one to act on.
type Superseding = { id: string; state: "done" | "running"; label: "Resolved" | "Relaunched" };

export type RunSummary = ReturnType<typeof present> & { supersededBy?: Superseding };

// Takes the runs newest first. The same request is the same words in the same project, whatever recipe ran it.
function supersededIn(runs: Row[]) {
  const newer = new Map<string, { done?: string; open?: string }>();
  const found = new Map<string, Superseding>();
  for (const run of runs) {
    const request = JSON.stringify([run.project_id, run.asked ?? run.recipe]);
    const seen = newer.get(request) ?? {};
    if (run.state === "failed") {
      if (seen.done) found.set(run.id, { id: seen.done, state: "done", label: "Resolved" });
      else if (seen.open) found.set(run.id, { id: seen.open, state: "running", label: "Relaunched" });
    }
    if (run.state === "done") seen.done ??= run.id;
    else if (isOpen(run)) seen.open ??= run.id;
    newer.set(request, seen);
  }
  return found;
}
export type Ask = RunSummary["asks"][number];

export async function listRuns(owner: Owner): Promise<RunSummary[]> {
  // Runs of checks are only in the list of the user of the checks. A link to one still opens it.
  const runs = await runsOf(owner, sql`and r.is_test = ${owner.isTest} order by r.created_at desc`);
  // What ended says enough by itself, except a run from before anvil stored where it failed.
  const looked = runs.filter((run) => isOpen(run) || (run.state === "failed" && !run.failed_step));
  const [found, declared] = await Promise.all([joinedRecords(looked.map(({ id }) => id)), declaredBy(runs)]);
  const records = Map.groupBy(found, ({ run_id }) => run_id);
  // Only what an open question shows. The pictures of the steps come with the run.
  const files = await filesToView(found.some(({ state, options }) => state === "pending" && "ask" in options && options.show?.length));
  const superseded = supersededIn(runs);
  return runs.map((run) => ({ ...present(run, declared(run), records.get(run.id) ?? [], files), supersededBy: superseded.get(run.id) }));
}

const ownRun = async (owner: Owner, id: string): Promise<Row | null> => (await runsOf(owner, sql`and r.id = ${id}`, sql`, run_mark(r) as mark`))[0] ?? null;

export async function getRun(owner: Owner, id: string) {
  const run = await ownRun(owner, id);
  if (!run) return null;
  const [records, bots, declared] = await Promise.all([joinedRecords([id]), directory.bots(), declaredBy([run])]);
  const recipe = declared(run);
  const files = await filesToView(records.some(({ result, options }) => result?.artifacts.length || ("ask" in options && options.show?.length)));
  const nameOf = (by: string) => {
    if (by === "owner") return "you";
    const bot = bots.find(({ id }) => by === `bot ${id}`);
    return bot ? botLabel(bot.name) : "a bot";
  };
  // What starts later uses the choice of the run, or else that of the project, as advance.ts has it.
  const choice = isOpen(run) ? (readChoice(run) ?? readChoice(run.project) ?? defaultChoice) : null;
  const { steps, lines } = graphOf({ run: { ...run, ...choice }, recipe: recipe && { ...recipe, version: run.version }, records, by: starterOf(run), nameOf, toView: files.artifact });
  const { total, rounds, ofStep } = await costsOf(run.id, steps);
  for (const step of steps) step.cost = ofStep(step);
  // One from before anvil stored the scripts has no code to show.
  const stored = run.recipe_id !== null;
  return { ...present(run, recipe, records, files), mark: run.mark ?? null, stored, steps, lines, cost: rounds.length ? { total, rounds } : null };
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
  const base = opened ?? run.inputs.base ?? ((await repositories.read(owner.id, repository, "")) as { default_branch: string }).default_branch;
  const { html_url: url, files } = compared.parse(
    await repositories.read(owner.id, repository, `/compare/${encodeURIComponent(String(base))}...${encodeURIComponent(commit)}`),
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
  if (run.state === "canceled") return;
  await call("cancel_recipe_run", { p_run_id: id, p_reason: "You canceled the flow" });
  wake({ kind: "discard", run: { id: run.id, owner_id: run.owner_id, project_id: run.project_id } });
}

// The fields of a recipe come from its inputs. One without a title is not for people and keeps its default, and so does
// one that no field can show.
function fieldsOf(inputs: Definition["inputs"]) {
  return Object.entries(inputs).flatMap(([name, input]) => {
    const { type, title, example, from, optional, default: preset } = input;
    if (!title || type === "json") return [];
    return [
      {
        name, kind: type, title, preset, example,
        long: ("long" in input && input.long) || false,
        from: from ?? null,
        required: !optional && preset === undefined,
        options: type === "choice" ? Object.entries(input.options).map(([value, label]) => ({ value, label })) : [],
      } as const,
    ];
  });
}

function offeredOf({ id, name, project_id, latest_version, latest: { definition } }: StoredRecipe) {
  const { steps, lines } = graphOf({ recipe: { ...definition, version: latest_version } });
  return {
    id, name,
    version: latest_version,
    title: definition.title,
    description: definition.description,
    // Null for one that every project can use.
    projectId: project_id,
    // The recipe it starts after by itself, where it is on.
    after: definition.on?.recipe ?? null,
    fields: fieldsOf(definition.inputs),
    steps, lines,
  };
}

export type Offered = ReturnType<typeof offeredOf>;
export type InputField = Offered["fields"][number];

// Everything a person needs to start a run: the projects, what each one can use and has on, and the threads that pushed
// something a recipe can work with.
export async function startOptions({ id, isTest }: Owner) {
  const [projects, recipes, accounts, pushed] = await Promise.all([
    directory.projects(),
    recipesOf(id),
    loadAccounts(id),
    rows<{ id: string; title: string; project_id: string | null; delivery: { branch: string; commit: string } }>("Loading the pushed threads", sql`
      select t.id, t.title, t.project_id, t.outputs->'delivery' as delivery from threads t
      where t.owner_id = ${id} and not hidden(t) and t.is_test = ${isTest} and t.outputs->'delivery'->>'status' = 'published' order by t.updated_at desc`),
  ]);
  const active = await activeRecipes(projects.map((project) => project.id));
  return {
    recipes: recipes.map(offeredOf),
    accounts,
    projects: projects
      .filter(({ repository }) => repository)
      .map((project) => ({
        id: project.id,
        name: project.name,
        choice: readChoice(project) ?? defaultChoice,
        // The ids of the recipes it can use. Its own win over general ones with the same name.
        recipes: usableIn(recipes, project.id).map((recipe) => recipe.id),
        active: Object.fromEntries(active.filter(({ project_id }) => project_id === project.id).map(({ recipe, inputs }) => [recipe, inputs])),
      })),
    pushed: pushed.map(({ id: thread, title, project_id, delivery }) => ({
      thread, title: shortTitle(title), projectId: project_id, branch: delivery.branch, commit: delivery.commit,
    })),
  };
}

export type StartOptions = Awaited<ReturnType<typeof startOptions>>;

async function ownProject({ id }: Owner, projectId: string) {
  const project = await row("Loading the project", sql`select id from projects where id = ${projectId} and owner_id = ${id} and access_lost_at is null`);
  if (!project) throw new RecipeError("not_found", "There is no such project.");
}

export async function turn(owner: Owner, projectId: string, recipe: string, on: boolean) {
  await ownProject(owner, projectId);
  await setActive({ ownerId: owner.id, projectId, name: recipe }, on, {});
}

export async function startForPerson(owner: Owner, { id, projectId, recipe: name, inputs, accountId, agent, model, effort, fast }: { id: string; projectId: string; recipe: string; inputs: Outputs; accountId?: string } & WantedModel) {
  await ownProject(owner, projectId);
  const recipe = await findRecipe({ ownerId: owner.id, projectId, name });
  try {
    await startRun({ clientId: null, projectId, recipe, version: recipe.latest_version, inputs, accountId, wanted: { agent, model, effort, fast }, follow: false, idempotencyKey: id });
  } catch (error) {
    if (!(error instanceof RecipeError) || !error.problems.length) throw error;
    const fields = recipe.latest.definition.inputs;
    throw new RecipeError("invalid_input", error.problems.map(({ input, message }) => `${fields[input]?.title ?? input}: ${message}`).join(". "));
  }
}

const authorOf = ({ client_id, client }: { client_id: string | null; client: { name: string } | null }) => (client_id === null ? "you" : (client ? botLabel(client.name) : "an unknown bot"));

// One recipe with the source of a version, the latest if none is asked for, and who saved each one. A deleted recipe
// still shows, because its runs do.
export async function getRecipe({ id: ownerId }: Owner, id: string, version?: number) {
  type Found = Pick<StoredRecipe, "name" | "project_id" | "latest_version"> & { deleted_at: string | null };
  const recipe = await row<Found>("Loading the recipe", sql`
    select r.name, r.project_id, r.latest_version, r.deleted_at from recipes r where r.id = ${id} and r.owner_id = ${ownerId} and not hidden(r)`);
  if (!recipe) return null;
  const [stored, versions] = await Promise.all([versionOf(id, version ?? recipe.latest_version), versionsOf(id)]);
  const { title, description, inputs, steps, jobs } = stored.definition;
  return {
    id,
    name: recipe.name,
    projectId: recipe.project_id,
    latestVersion: recipe.latest_version,
    deleted: recipe.deleted_at !== null,
    version: stored.version,
    source: stored.source,
    title, description, steps, jobs,
    fields: fieldsOf(inputs),
    versions: versions.map((entry) => ({ version: entry.version, by: authorOf(entry), createdAt: entry.created_at })),
  };
}

// What a person saves is theirs, so what runs it needs no write access of a bot.
export async function saveForPerson(owner: Owner, { projectId, name, baseVersion, source }: { projectId: string | null; name: string; baseVersion: number | null; source: string }) {
  if (projectId) await ownProject(owner, projectId);
  const { id, version } = await saveRecipe({ ownerId: owner.id, projectId, name, baseVersion, source, clientId: null });
  return { id, version };
}

export async function deleteForPerson({ id: ownerId }: Owner, id: string) {
  if (!(await recipesOf(ownerId)).some((recipe) => recipe.id === id)) throw new RecipeError("not_found", "There is no such recipe.");
  await deleteRecipe(id);
}

// What a run really runs: the source and the shape of its own version.
export async function recipeOfRun(owner: Owner, runId: string) {
  const run = await ownRun(owner, runId);
  if (!run?.recipe_id) return null;
  const { source, definition, ...stored } = await versionOf(run.recipe_id, run.version);
  return { recipeId: run.recipe_id, name: run.recipe, version: run.version, by: authorOf(stored), source, title: definition.title, steps: definition.steps, jobs: definition.jobs };
}
