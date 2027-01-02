import "server-only";
import { rows } from "../database/client";
import { sql } from "../database/sql";
import { chooseModel, type WantedModel } from "@anvil/protocol";
import { checksOf, type Definition } from "@anvil/recipes";
import { parseDocument } from "yaml";
import { z } from "zod";
import { accountOf } from "../accounts/account-of";
import { loadAccounts } from "../accounts/accounts";
import { connection } from "../router/server";
import { wake } from "../later";
import { RecipeError } from "../recipes/runs";
import { graphOf } from "../recipes/steps";
import { describe, nextVersionOf, recipesOf, saveRecipe, startRun, versionOf, type StoredRecipe } from "../recipes/stored";
import type { Owner } from "../owner";
import { choiceOf } from "../threads/choice";
import { wantedModel } from "../threads/wanted-model";
import { changeModels, flowName, flowSource, type StepModels } from "./flow";
import { readCi, WORKFLOW_FILE } from "../workflow/declaration";
import { WorkflowError } from "../workflow/read";
import { readPlan } from "./store";
import { readApproval, readPlannedThread } from "./threads";

const RULES = ["AGENTS.md", "CLAUDE.md"];

// The first file with rules at the root of the repository.
async function rulesOf(ownerId: string, repository: string) {
  const repositories = connection()?.repositories;
  if (!repositories) return null;
  const files = (await repositories.read(ownerId, repository, "/contents")) as { name: string; type: string }[];
  const name = RULES.find((rule) => files.some((file) => file.name === rule && file.type === "file"));
  if (!name) return null;
  const { content } = (await repositories.read(ownerId, repository, `/contents/${name}`)) as { content: string };
  return Buffer.from(content, "base64").toString("utf8").trim();
}

function ciOf(source: Buffer | null) {
  try {
    return readCi(source);
  } catch (error) {
    throw error instanceof WorkflowError ? new RecipeError("invalid_input", error.message) : error;
  }
}

const workflowFile = z.object({
  name: z.string().optional(),
  on: z.union([z.string().transform((event) => [event]), z.array(z.string())]).transform((events) => Object.fromEntries(events.map((event) => [event, null]))).or(z.record(z.string(), z.unknown())),
});
const trigger = z.object({
  branches: z.union([z.string().transform((branch) => [branch]), z.array(z.string())]).optional(),
  workflows: z.union([z.string().transform((name) => [name]), z.array(z.string())]).optional(),
});

// The workflows that release the default branch after every push to it. A flow waits for them, so a release that may not
// start, such as one for tags or for some paths, is not one of them. later has what starts after one and not by a push,
// such as a build of images, and afterCi those of both that nothing but the end of CI starts.
async function releasesOf(ownerId: string, repository: string): Promise<{ releases: string[]; later: string[]; afterCi: string[] }> {
  const none = { releases: [], later: [], afterCi: [] };
  const repositories = connection()?.repositories;
  if (!repositories) return none;
  const folder = async (path: string) => (await repositories.read(ownerId, repository, `/contents${path}`)) as { name: string; path: string }[];
  const has = (files: { name: string }[], name: string) => files.some((file) => file.name === name);
  if (!has(await folder(""), ".github") || !has(await folder("/.github"), "workflows")) return none;
  const paths = (await folder("/.github/workflows")).map(({ path }) => path).filter((path) => /\.ya?ml$/.test(path));
  const [{ default_branch: branch }, files, [declared]] = await Promise.all([
    repositories.read(ownerId, repository, "") as Promise<{ default_branch: string }>,
    repositories.filesOf(ownerId, repository, paths),
    repositories.filesOf(ownerId, repository, [WORKFLOW_FILE]),
  ]);
  const ci = ciOf(declared ?? null);
  const workflows = files.flatMap((file, index) => {
    const { data } = workflowFile.safeParse(file && parseDocument(file.toString("utf8")).toJS());
    return data ? [{ ...data, path: paths[index]!, name: data.name ?? paths[index]! }] : [];
  });

  const onBranch = (event: unknown) => {
    const { data } = trigger.safeParse(event ?? {});
    return data && (!data.branches || data.branches.some((name) => [branch, "*", "**"].includes(name))) ? data : null;
  };
  const startedBy = (on: Record<string, unknown>) => ("workflow_run" in on ? (onBranch(on.workflow_run)?.workflows ?? []) : []);
  // Each push starts it, or a workflow that each push starts.
  function followsPush({ name, on }: (typeof workflows)[number], after: string[] = []): boolean {
    if ("push" in on) {
      const narrowed = Object.keys(on.push ?? {}).some((key) => key !== "branches");
      if (!narrowed && onBranch(on.push)) return true;
    }
    const before = startedBy(on);
    return workflows.some((other) => before.includes(other.name) && !after.includes(other.name) && followsPush(other, [...after, name]));
  }
  const releases = workflows
    .filter((workflow) => /\b(release|deploy)/i.test(`${workflow.name} ${workflow.path}`) && followsPush(workflow))
    .map(({ name }) => name);
  const isRelease = (name: string) => releases.includes(name);
  function followsRelease({ name, on }: (typeof workflows)[number], after: string[] = []): boolean {
    const before = startedBy(on);
    return before.some(isRelease) || workflows.some((other) => before.includes(other.name) && !after.includes(other.name) && followsRelease(other, [...after, name]));
  }
  const later = workflows.filter((workflow) => !("push" in workflow.on) && !isRelease(workflow.name) && followsRelease(workflow)).map(({ name }) => name);
  function onlyAfterCi({ name, path, on }: (typeof workflows)[number], after: string[] = []): boolean {
    if (name === ci || path.split("/").at(-1) === ci) return true;
    const before = startedBy(on);
    return !("push" in on) && before.length > 0 && before.every((first) => workflows.some((other) => other.name === first && !after.includes(first) && onlyAfterCi(other, [...after, name])));
  }
  const afterCi = workflows.filter((workflow) => [...releases, ...later].includes(workflow.name) && onlyAfterCi(workflow)).map(({ name }) => name);
  return { releases, later, afterCi };
}

// What checks a commit that is put together, from what the default branch has. The script fills in which commit it is.
async function commandsOf(ownerId: string, repository: string) {
  const repositories = connection()?.repositories;
  if (!repositories) return null;
  const { default_branch: branch } = (await repositories.read(ownerId, repository, "")) as { default_branch: string };
  const read = (path: string) => repositories.read(ownerId, repository, `/${path}`);
  return checksOf({ read }, branch, { commit: "${{ needs.integrate.commit }}", holder: "${{ needs.integrate.branch }}" });
}

const planOf = ({ latest }: StoredRecipe) => latest.definition.inputs.plan?.default as { thread_id?: string; version?: number } | undefined;

const stepModels = z.record(z.string(), z.strictObject(wantedModel));

// What the thread of a plan answers when a flow does the work.
export const HANDED_OVER = "The plan was approved and runs as a flow, so this thread has nothing left to do. Its page in Plans has the run.";

// What the recipe declares for its threads. Null for one whose script chooses them itself.
const modelsIn = ({ inputs }: Definition): StepModels | null => stepModels.safeParse(inputs.models?.default).data ?? null;

// The bot that starts it, whose write access then counts. Without one it is the owner.
type Starter = { clientId?: string; idempotencyKey?: string };

type FlowWanted = Starter & { threadId: string; version: number; note?: string; wanted?: WantedModel; models?: StepModels; follow?: boolean };

// The recipe of a plan, ready to be stored and started. One that was already made from this version is used as it is now,
// so an edit of it is never written over. A newer version of the plan, or other models, is a newer version of the recipe.
export async function prepareFlow(
  owner: Pick<Owner, "id">,
  { threadId, version, note, wanted: asked = {}, models: changed = {}, clientId, idempotencyKey, follow }: FlowWanted,
) {
  const thread = await readPlannedThread(owner.id, threadId);
  const plan = await readPlan(threadId, version);
  if (!thread || !plan) throw new RecipeError("not_found", "There is no such plan.");
  const { project } = thread;
  if (!project?.repository) throw new RecipeError("invalid_input", "The project of this plan has no repository, so a flow has nowhere to work.");

  // Without another choice it works with the one of the thread, which is what was chosen when the plan was approved.
  const choice = chooseModel(choiceOf(thread), asked);
  // The flow works with the account of the project, which can be another one than that of the thread.
  const noCredits = accountOf((await loadAccounts(owner.id)).accounts, choice.agent, project.name)?.no_usage_credits === true;
  if (noCredits) choice.fast = false;
  const recipes = (await recipesOf(owner.id)).filter(({ project_id }) => project_id === project.id);
  const mine = recipes.find((recipe) => planOf(recipe)?.thread_id === threadId);
  const stored = mine && planOf(mine)?.version === version ? mine : null;
  const wanted = flowName(plan.spec);
  // Another plan can have the same title.
  const name = mine?.name ?? (recipes.some((recipe) => recipe.name === wanted) ? `${wanted}-${threadId.slice(4, 12)}` : wanted);

  const toDefaultBranch = project.deliver_to_default;
  const written = stored
    ? (await versionOf(stored.id, stored.latest_version)).source
    : flowSource({
        threadId, version, spec: plan.spec, agent: choice.agent,
        note: note ?? (await readApproval(threadId))?.note ?? null,
        rules: await rulesOf(owner.id, project.repository),
        toDefaultBranch,
        ...(toDefaultBranch ? await releasesOf(owner.id, project.repository) : { releases: [], later: [], afterCi: [] }),
        commands: toDefaultBranch ? await commandsOf(owner.id, project.repository) : null,
      });
  const definition = stored?.latest.definition ?? (await describe(written));
  const models = modelsIn(definition);
  const changes = Object.entries(changed).map(([step, model]): [string, WantedModel] => [step, noCredits && model.fast ? { ...model, fast: false } : model]);
  const unknown = changes.find(([step]) => !models || !(step in models));
  if (unknown) throw new RecipeError("invalid_input", `The flow has no model to change for ${unknown[0]}.`);
  for (const [, model] of changes) chooseModel(choice, model);
  const source = models && changes.length ? changeModels(written, models, { ...models, ...Object.fromEntries(changes) }) : written;
  if (source === null) throw new RecipeError("invalid_input", "The script of this flow was edited, so its models are changed there.");

  const next = await nextVersionOf({ ownerId: owner.id, projectId: project.id, name });
  const kept = stored && !changes.length ? { id: stored.id, version: stored.latest_version } : null;
  return {
    name, definition, models, noCredits,
    version: kept?.version ?? next,
    // What it gets when a model is changed, and null when that can only be done in its script.
    changedVersion: models && changeModels(written, models, models) !== null ? next : null,
    stored: kept !== null,
    async start() {
      const recipe = kept ?? (await saveRecipe({ ownerId: owner.id, projectId: project.id, name, baseVersion: mine?.latest_version ?? null, source, clientId: clientId ?? null }));
      const run = await startRun({
        clientId: clientId ?? null, idempotencyKey, projectId: project.id, recipe: { id: recipe.id, name }, version: recipe.version,
        inputs: { plan: { thread_id: threadId, version } }, wanted: choice,
        // The bot of the plan also hears about it when a person starts its flow.
        follow: follow ?? thread.client !== null,
      });
      wake({ kind: "recipes" });
      return run.id;
    },
  };
}

// What that recipe is going to do, for who decides it.
export async function previewFlow(owner: Pick<Owner, "id">, plan: Pick<FlowWanted, "threadId" | "version">) {
  const { name, definition, models, noCredits, version, changedVersion, stored } = await prepareFlow(owner, plan);
  const { steps, lines } = graphOf({ recipe: { ...definition, version } });
  return { name, version, changedVersion, stored, models, noCredits, steps: steps.map(({ id, label, kind, repeats }) => ({ id, label, kind, repeats })), lines };
}

export type FlowPreview = Awaited<ReturnType<typeof previewFlow>>;

// The runs of the flow of a plan, the newest first.
export const runsOfPlan = (ownerId: string, threadId: string) =>
  rows<{ id: string; created_at: string }>("Loading the runs of the plan", sql`
    select r.id, r.created_at from recipe_runs r
    where r.owner_id = ${ownerId} and not hidden(r) and r.inputs->'plan'->>'thread_id' = ${threadId} order by r.created_at desc`);
