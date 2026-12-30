import "server-only";
import { createHash } from "node:crypto";
import { after } from "next/server";
import {
  advance,
  events,
  recipes,
  type GitHub,
  type Host,
  type Permissions,
  type StoredArtifact,
  type Tools,
} from "@anvil/recipes";
import { RepositoryError, type RepositoryChange } from "@anvil/protocol";
import type { RepositoryAccess } from "@/lib/github/service";
import { hasWriteGrant } from "@/lib/github/write-grants";
import { connection } from "@/lib/router/server";
import { adminClient } from "@/lib/supabase/admin";
import { deliverDue } from "@/lib/webhooks/deliver";
import { call, findRecipe, RecipeError, recordsOf, startRun, stepId, type RecipeRecord, type RecipeRun } from "./runs";

const LEASE_MS = 5 * 60_000;

type Project = { id: string; repository: string | null; deliver_to_default: boolean };

async function projectOf(run: Pick<RecipeRun, "project_id">) {
  const { data, error } = await adminClient()
    .from("projects")
    .select("id, repository, deliver_to_default")
    .eq("id", run.project_id)
    .single<Project>();
  if (error) throw new Error(`Loading the project failed: ${error.code}`);
  return data;
}

// What a person starts can write, as their threads can. A bot needs its grant.
const mayWrite = async (run: RecipeRun) => run.client_id === null || hasWriteGrant(run.project_id, run.client_id);

const describeChange = ({ kind, ...values }: RepositoryChange) => {
  const target = "number" in values ? `#${values.number}` : values.branch;
  return `${kind} ${target}${"commit" in values ? ` at ${values.commit}` : ""}`;
};

const NEEDED: Record<RepositoryChange["kind"], string[]> = {
  "create-branch": ["contents:write"],
  "merge-into-branch": ["contents:write"],
  "forward-branch": ["contents:write"],
  "delete-branch": ["contents:write"],
  "open-pull-request": ["pull_requests:write"],
  "merge-pull-request": ["contents:write", "pull_requests:write"],
};

function gitHubFor(run: RecipeRun, project: Project, repositories: RepositoryAccess | null, permissions: Permissions): GitHub {
  const { repository } = project;
  const connected = () => {
    if (!repository || !repositories) throw new RepositoryError("access_not_allowed", "The project has no repository anvil can reach");
    return { repository, repositories };
  };
  const read = (path: string) => {
    const { repository, repositories } = connected();
    return repositories.read(repository, path && `/${path}`);
  };
  return {
    read,
    defaultBranch: async () => ((await read("")) as { default_branch: string }).default_branch,
    async change(change) {
      const { repository, repositories } = connected();
      const missing = NEEDED[change.kind].filter((permission) => !permissions.github?.includes(permission));
      if (missing.length) throw new Error(`The job does not declare ${missing.join(", ")}, which ${change.kind} needs`);
      if (!(await mayWrite(run))) throw new RepositoryError("write_not_granted", "This bot has no write access to the project");
      await call("record_recipe_write", { p_run_id: run.id, p_change: describeChange(change) });
      return repositories.change(repository, project.deliver_to_default, change);
    },
  };
}

const shownHash = (files: StoredArtifact[]) =>
  createHash("sha256").update(files.map(({ name, sha256 }) => `${sha256} ${name}\n`).join("")).digest("hex");

function hostFor(run: RecipeRun, project: Project, repositories: RepositoryAccess | null): Host<Tools> {
  const at = ({ job, name }: { job: string; name: string }) => ({ p_run_id: run.id, p_job: job, p_name: name });
  const titled = (name: string) => `${run.recipe}: ${name}`;
  const started = (key: { job: string; name: string }, args: Record<string, unknown>) =>
    call<void>("start_recipe_thread", { ...at(key), ...args }).catch((error) => {
      throw error instanceof RecipeError ? new RecipeError(error.code, error.message, stepId(key)) : error;
    });
  return {
    tools: (permissions) => ({ github: gitHubFor(run, project, repositories, permissions) }),

    async startThread(key, options) {
      const access = options.access ?? (project.repository ? "read" : "none");
      if (access === "write" && !(await mayWrite(run))) {
        throw new RecipeError("invalid_state", `${key.name} needs write access to the project, and this bot has none`, stepId(key));
      }
      return started(key, {
        p_kind: "thread",
        p_prompt: options.prompt,
        p_title: options.title ?? titled(key.name),
        p_access: access,
        p_model: options.model ?? null,
        // The branch of a thread is how the next threads get its commits.
        p_delivery: access === "write" ? {} : null,
        p_continue: options.continue ?? null,
      });
    },

    startMachine: (key, { runsOn, setup, commands, artifacts }) =>
      started(key, {
        p_kind: "step",
        p_prompt: commands.map((command) => (command.length > 500 ? `${command.slice(0, 500)}…` : command)).join("\n"),
        p_title: titled(key.name),
        p_access: project.repository ? "read" : "none",
        p_workflow: { runsOn, setup, desktop: false, steps: commands.map((command) => ({ run: command })), artifacts },
      }),

    saveStep: (key, result) => call("save_recipe_step", { ...at(key), p_result: result }),

    addWait(key, options) {
      const asks = "ask" in options;
      const shown = asks && options.show?.length ? { shown_sha256: shownHash(options.show) } : {};
      return call("add_recipe_wait", { ...at(key), p_options: { ...options, ...shown }, p_asks: asks });
    },
  };
}

async function startFollowing(run: RecipeRun, outputs: RecipeRun["outputs"]) {
  for (const recipe of recipes.filter(({ on }) => on?.recipe === run.recipe)) {
    const { data, error } = await adminClient()
      .from("recipe_activations")
      .select("recipe")
      .eq("project_id", run.project_id)
      .eq("recipe", recipe.name);
    if (error) throw new Error(`Loading the activation failed: ${error.code}`);
    if (!data.length) continue;
    await startRun({
      clientId: run.client_id,
      projectId: run.project_id,
      recipe: recipe.name,
      inputs: {},
      event: { recipe_run_id: run.id, recipe: run.recipe, inputs: run.inputs, outputs },
      idempotencyKey: `after:${run.id}:${recipe.name}`,
    });
  }
}

const save = (run: RecipeRun, state: string, rest: Record<string, unknown> = {}) =>
  call<boolean>("save_recipe_run", { p_run_id: run.id, p_state: state, ...rest });

async function pass(run: RecipeRun, repositories: RepositoryAccess | null) {
  const recipe = findRecipe(run.recipe);
  if (recipe?.version !== run.version) {
    await save(run, "failed", { p_failure: `It started with version ${run.version} of ${run.recipe}, and anvil now has ${recipe ? `version ${recipe.version}` : "no recipe with that name"}` });
    return;
  }
  const [project, records] = await Promise.all([projectOf(run), recordsOf([run.id])]);
  const outcome = await advance(recipe, { input: run.inputs, event: run.event, records }, hostFor(run, project, repositories));
  if (outcome.state === "done") {
    await startFollowing(run, outcome.outputs);
    await save(run, "done", { p_outputs: outcome.outputs });
  } else if (outcome.state === "failed") {
    await save(run, "failed", { p_failure: outcome.failure, p_failed_step: outcome.step });
  } else {
    const waits = (await recordsOf([run.id])).some(({ kind, state }) => kind === "wait" && state === "pending");
    await save(run, waits ? "waiting" : "running");
  }
}

async function lookForEvents(repositories: RepositoryAccess | null) {
  const { data, error } = await adminClient()
    .from("recipe_records")
    .select("*, run:recipe_runs!inner(*)")
    .eq("kind", "wait")
    .eq("state", "pending")
    .not("options->>event", "is", null)
    .in("run.state", ["queued", "running", "waiting"])
    .returns<(RecipeRecord & { run: RecipeRun })[]>();
  if (error) throw new Error(`Loading the events to look for failed: ${error.code}`);
  await Promise.all(
    data.map(async ({ run, job, name, options }) => {
      if (!("event" in options)) return;
      try {
        const github = gitHubFor(run, await projectOf(run), repositories, {});
        const outputs = await events[options.event]?.(github, options.match);
        if (!outputs) return;
        await call("settle_recipe_wait", {
          p_run_id: run.id,
          p_job: job,
          p_name: name,
          p_result: { outputs, artifacts: [], answered_by: options.event },
        });
      } catch (error) {
        console.error("An event could not be read", run.id, error instanceof Error ? error.message : "unknown");
      }
    }),
  );
}

async function advanceRecipes() {
  const connected = connection();
  if (!connected) return;
  await lookForEvents(connected.repositories);
  for (;;) {
    const [run] = await call<RecipeRun[]>("claim_recipe_run", { p_until: new Date(Date.now() + LEASE_MS).toISOString() });
    if (!run) break;
    try {
      await pass(run, connected.repositories);
    } catch (error) {
      if (error instanceof RecipeError) {
        await save(run, "failed", { p_failure: error.message, p_failed_step: error.step });
        continue;
      }
      // The lease stays, so the run is taken again when it ends.
      console.error("A recipe run could not go on", run.id, error instanceof Error ? error.message : "unknown");
    }
  }
  await connected.router.dispatch();
  await deliverDue();
}

export function recipesChanged() {
  after(() => advanceRecipes().catch((error) => console.error("Recipes failed", error instanceof Error ? error.message : "unknown")));
}
