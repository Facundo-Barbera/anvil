import "server-only";
import { row, rows } from "../database/client";
import { sql } from "../database/sql";
import { createHash } from "node:crypto";
import {
  advance,
  Broken,
  events,
  NEEDED,
  type GitHub,
  type Host,
  type Outputs,
  type Permissions,
  type StoredArtifact,
} from "@anvil/recipes";
import { chooseModel, defaultChoice, gitHubProxy, ModelChoiceError, readChoice, RepositoryError, type RepositoryChange, type StoredChoice, type Wake, type WantedModel } from "@anvil/protocol";
import { notRead, type RepositoryAccess } from "../github/service";
import { signed } from "../github/signature";
import { later } from "../later";
import { ToolError } from "../mcp/errors";
import { ORIGIN, runUrl } from "../mcp/links";
import { botThreads } from "../mcp/threads";
import { READS_GITHUB } from "../plans/flow";
import { passingReason } from "../passing";
import { connection } from "../router/server";
import { choiceArgs, wantsModel } from "../threads/choice";
import { choiceOfThread } from "../threads/stored-choice";
import { deliverDue } from "../webhooks/deliver";
import { readCi, WORKFLOW_FILE } from "../workflow/declaration";
import { WorkflowError } from "../workflow/read";
import { call, RecipeError, recordsOf, stepId, type RecipeRecord, type RecipeRun } from "./runs";
import { startRun, versionOf } from "./stored";

const LEASE_MS = 5 * 60_000;
// The database that could not answer a pass rarely answers right after it.
const RELEASE_AGAIN_MS = 2_000;

// A run keeps its version, so after a relaunch the check of an older plan is told how it reads GitHub.
const promptOf = (run: RecipeRun, key: { job: string; name: string }, prompt: string) =>
  run.relaunches && run.inputs.plan && stepId(key) === "verify/verify" && !prompt.includes(READS_GITHUB) ? `${READS_GITHUB}\n\n${prompt}` : prompt;

type Project = StoredChoice & { id: string; repository: string | null; deliver_to_default: boolean };

const projectOf = async (run: Pick<RecipeRun, "project_id">) =>
  (await row<Project>("Loading the project", sql`select id, repository, deliver_to_default, agent, model, effort, fast from projects where id = ${run.project_id}`))!;

const describeChange = ({ kind, ...values }: RepositoryChange) => {
  const target = "number" in values ? `#${values.number}` : values.branch;
  return `${kind} ${target}${"commit" in values ? ` at ${values.commit}` : ""}`;
};

// What the token of every other read does not reach. A log is text, and everything else JSON.
const OF_ACTIONS = /^\/(actions\/(runs|jobs|workflows|artifacts)|check-runs)(\/|$)/;

// Reads it as a machine does, with a token for only that.
async function readActions(repositories: RepositoryAccess, run: RecipeRun, repository: string, path: string) {
  const request = new Request(`${ORIGIN}${gitHubProxy}/api/repos/${repository}${path}`, {
    headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
    signal: AbortSignal.timeout(20_000),
  });
  const response = await repositories.readAs(request, { reader: `recipe run ${run.id}`, person: run.owner_id, repository });
  if (!response.ok) throw await notRead(response, path);
  const text = await response.text();
  return response.headers.get("content-type")?.startsWith("application/json") ? (JSON.parse(text) as unknown) : text;
}

function gitHubFor(run: RecipeRun, project: Project, repositories: RepositoryAccess | null, permissions: Permissions): GitHub {
  const { repository } = project;
  const connected = () => {
    if (!repository || !repositories) throw new RepositoryError("access_not_allowed", "The project has no repository anvil can reach");
    return { repository, repositories };
  };
  const read = async (path: string) => {
    const { repository, repositories } = connected();
    // A bot wrote the path. It stays inside the repository, whatever the token could reach.
    const root = `/repos/${repository}`;
    const { pathname, origin, search } = new URL(`https://api.github.com${root}${path && `/${path}`}`);
    if (origin !== "https://api.github.com" || (pathname !== root && !pathname.startsWith(`${root}/`))) {
      throw new RepositoryError("invalid_input", `${path} is outside of the repository of the project`);
    }
    const inside = pathname.slice(root.length);
    if (OF_ACTIONS.test(inside)) return readActions(repositories, run, repository, `${inside}${search}`);
    return repositories.read(run.owner_id, repository, path && `/${path}`);
  };
  return {
    read,
    defaultBranch: async () => ((await read("")) as { default_branch: string }).default_branch,
    async ciWorkflow() {
      const { repository, repositories } = connected();
      const [file] = await repositories.filesOf(run.owner_id, repository, [WORKFLOW_FILE]);
      return readCi(file ?? null);
    },
    async pullRequest(number) {
      const { repository, repositories } = connected();
      return repositories.pullRequest(run.owner_id, repository, number);
    },
    async change(change) {
      const { repository, repositories } = connected();
      const missing = NEEDED[change.kind].filter((permission) => !permissions.github?.includes(permission));
      if (missing.length) throw new RepositoryError("access_not_allowed", `The job does not declare ${missing.join(", ")}, which ${change.kind} needs`);
      // It refuses what the run may not write.
      await call("record_recipe_write", { p_run_id: run.id, p_change: describeChange(change) });
      const wanted = change.kind === "open-pull-request" ? { ...change, body: await signed(change.body, run.owner_id, runUrl(run.id)) } : change;
      return repositories.change(run.owner_id, repository, project.deliver_to_default, wanted);
    },
  };
}

// A script only hears what GitHub or anvil said no to. Without an answer, or with one about this moment, the step has no
// result yet.
const answered = <T>(work: Promise<T>) =>
  work.catch((error) => {
    const isAnswer = (error instanceof RepositoryError || error instanceof RecipeError) && !passingReason(error);
    throw isAnswer ? error : new Broken(error);
  });

function gitHubOfScript(github: GitHub): GitHub {
  return {
    read: (path) => answered(github.read(path)),
    defaultBranch: () => answered(github.defaultBranch()),
    ciWorkflow: () => answered(github.ciWorkflow()),
    pullRequest: (number) => answered(github.pullRequest(number)),
    change: (change) => answered(github.change(change)),
  };
}

const shownHash = (files: StoredArtifact[]) =>
  createHash("sha256").update(files.map(({ name, sha256 }) => `${sha256} ${name}\n`).join("")).digest("hex");

// Their answer or what they are given is a secret, and a run stores and shows both.
const WITH_SECRETS = ["issue_bot_token", "list_bot_tokens", "revoke_bot_token", "add_claude_account", "update_claude_account", "add_opencode_account", "update_opencode_account", "register_webhook", "rotate_webhook_secret"];

// Calls a tool of MCP as the bot that started the run, or else as the one that saved the recipe, and only in the project
// of the run.
async function callTool(run: RecipeRun, savedBy: string | null, id: string, wanted: { tool: string; arguments: Outputs }) {
  const refused = (why: string) => ({ refused: why });
  const bot = run.client_id ?? savedBy;
  if (!bot) return refused("anvil/mcp works as a bot, and a person saved this recipe and started this run");
  // The tools also start runs, which come back to this file.
  const { toolsFor } = await import("../mcp/tools");
  const identity = { id: bot, ownerId: run.owner_id, tokenId: "", projectIds: [run.project_id] };
  const tool = toolsFor(identity).find(({ name }) => name === wanted.tool);
  if (!tool) return refused(`There is no tool named ${wanted.tool}`);
  if (WITH_SECRETS.includes(tool.name)) return refused(`${tool.name} is about a secret, which a run would store. A bot calls it by itself`);
  // Otherwise a bot could save a recipe and wait for one with more rights to start it.
  const isOfAnother = run.client_id && savedBy && run.client_id !== savedBy;
  if (isOfAnother && !tool.annotations.readOnlyHint && !(await call<boolean>("recipe_may_write", { p_run_id: run.id }))) {
    return refused(`${tool.name} changes something, and another bot saved this recipe. Both need write access to the project`);
  }
  // The same call again, after the server stopped in the middle of it, does nothing twice. A relaunch is another call.
  const once = "idempotency_key" in tool.input.shape && wanted.arguments.idempotency_key === undefined && (tool.name !== "approve" || wanted.arguments.as_flow) ? { idempotency_key: [run.id, id, ...(run.relaunches ? [run.relaunches] : [])].join(":") } : {};
  // A run or thread that a step starts is followed like its own run, unless the step says otherwise. An answer to a run starts none.
  const starts = "follow" in tool.input.shape && (tool.name !== "reply" || wanted.arguments.recipe_run_id === undefined);
  const followed = starts ? { follow: run.follow } : {};
  const input = tool.input.safeParse({ ...followed, ...wanted.arguments, ...once });
  if (!input.success) return refused(`${tool.name} was not given what it needs: ${input.error.issues.map(({ path, message }) => [path.join("."), message].filter(Boolean).join(": ")).join("; ")}`);
  try {
    const context = {
      bot: identity,
      threads: botThreads(),
      // Every pass goes on with what is new when it ends. See advanceRecipes.
      wake() {},
      wakeRecipes() {},
    };
    return { outputs: tool.output.parse(await tool.run(input.data, context)) as Outputs };
  } catch (error) {
    if (error instanceof ToolError && !error.details.retryable) return refused(error.message);
    throw error;
  }
}

function hostFor(run: RecipeRun, project: Project, repositories: RepositoryAccess | null, savedBy: string | null): Host {
  const at = ({ job, name }: { job: string; name: string }) => ({ p_run_id: run.id, p_job: job, p_name: name });
  const titled = (name: string) => `${run.recipe}: ${name}`;
  const started = (key: { job: string; name: string }, args: Record<string, unknown>) =>
    call<void>("start_recipe_thread", { ...at(key), ...args }).catch((error) => {
      throw error instanceof RecipeError ? new RecipeError(error.code, error.message, stepId(key)) : error;
    });
  const ofRun = readChoice(run) ?? readChoice(project) ?? defaultChoice;
  // What the step names wins. A thread that goes on keeps what it has where the step names nothing.
  async function choiceFor(wanted: WantedModel, continued?: string) {
    if (!continued) return chooseModel(ofRun, wanted);
    return wantsModel(wanted) ? chooseModel(await choiceOfThread(continued), wanted) : null;
  }
  return {
    github: (permissions) => gitHubOfScript(gitHubFor(run, project, repositories, permissions)),

    async startThread(key, options) {
      const access = options.access ?? (project.repository ? "read" : "none");
      const choice = await choiceFor(options, options.continue).catch((error) => {
        throw error instanceof ModelChoiceError ? new RecipeError("invalid_input", error.message, stepId(key)) : error;
      });
      return started(key, {
        p_kind: "thread",
        p_prompt: promptOf(run, key, options.prompt),
        p_title: options.title ?? titled(key.name),
        p_access: access,
        ...choiceArgs(choice),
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
        ...choiceArgs(ofRun),
        p_access: project.repository ? "read" : "none",
        p_workflow: { runsOn, setup, desktop: false, steps: commands.map((command) => ({ run: command })), artifacts },
      }),

    saveStep: (key, result) => call("save_recipe_step", { ...at(key), p_result: result }),

    callTool: (key, wanted) => callTool(run, savedBy, stepId(key), wanted),

    addWait(key, options) {
      const asks = "ask" in options;
      const shown = asks && options.show?.length ? { shown_sha256: shownHash(options.show) } : {};
      return call("add_recipe_wait", { ...at(key), p_options: { ...options, ...shown }, p_asks: asks });
    },
  };
}

async function startFollowing(run: RecipeRun, outputs: RecipeRun["outputs"]) {
  for (const { recipe_id: id, version, name } of await call<{ recipe_id: string; version: number; name: string }[]>("following_recipes", { p_run_id: run.id })) {
    await startRun({
      clientId: run.client_id,
      projectId: run.project_id,
      recipe: { id, name },
      version,
      inputs: {},
      event: { recipe_run_id: run.id, recipe: run.recipe, inputs: run.inputs, outputs },
      accountId: run.claude_account_id,
      wanted: readChoice(run) ?? undefined,
      follow: false,
      idempotencyKey: `after:${run.id}:${name}`,
    }).catch((error) => {
      // What this run did is done, whether another recipe can follow it or not.
      if (!(error instanceof RecipeError)) throw error;
      console.error("A recipe could not follow a run", run.id, id, error.message);
    });
  }
}

// What a step put on a branch only to run CI. mergeQueue names it inside staging. See stageCommit in helpers.ts of
// packages/recipes.
function stagedBy({ result }: RecipeRecord) {
  const { branch, staging } = (result?.outputs ?? {}) as { branch?: unknown; staging?: { branch?: unknown } | null };
  return [branch, staging?.branch].filter((name): name is string => typeof name === "string" && name.startsWith("anvil-staging/"));
}

// A run that failed or was canceled while CI ran never gets to the step that deletes these branches, which also closes
// their pull requests. Its checks go on, so a relaunch still finds them.
export async function discardStaged(run: Extract<Wake, { kind: "discard" }>["run"]) {
  try {
    const branches = new Set((await recordsOf([run.id])).flatMap(stagedBy));
    const repositories = connection()?.repositories;
    if (!branches.size || !repositories) return;
    const { repository } = await projectOf(run);
    if (!repository) return;
    for (const branch of branches) await repositories.change(run.owner_id, repository, false, { kind: "delete-branch", branch });
  } catch (error) {
    console.error("What a run sent to CI could not be discarded", run.id, reasonOf(error));
  }
}

async function save(run: RecipeRun, state: string, rest: { p_outputs?: RecipeRun["outputs"]; p_failure?: string; p_failed_step?: string | null } = {}) {
  const saved = await call<boolean>("save_recipe_run", { p_run_id: run.id, p_state: state, ...rest });
  if (saved && state === "failed") later(() => discardStaged(run));
}

async function pass(run: RecipeRun, repositories: RepositoryAccess | null) {
  if (!run.recipe_id) {
    await save(run, "failed", { p_failure: `There is no stored version ${run.version} of ${run.recipe}` });
    return;
  }
  const [project, records, { source, helpers, definition, client_id: savedBy }] = await Promise.all([projectOf(run), recordsOf([run.id]), versionOf(run.recipe_id, run.version)]);
  const recipe = { source, helpers: helpers.source, definition };
  const outcome = await advance(recipe, { input: run.inputs, event: run.event, records }, hostFor(run, project, repositories, savedBy));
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

// With a repository, all that is waited for in it, and otherwise what was not looked at for long enough.
async function lookForEvents(repositories: RepositoryAccess | null, repository?: string, event?: string) {
  const waits = await rows<RecipeRecord & { run: RecipeRun }>("Loading the events to look for", sql`
    select w.*, to_json(r) as run from public.take_event_waits(p_repository => ${repository ?? null}, p_event => ${event ?? null}) w join recipe_runs r on r.id = w.run_id`);
  await Promise.all(
    waits.map(async ({ run, job, name, options }) => {
      if (!("event" in options)) return;
      const at = { p_run_id: run.id, p_job: job, p_name: name };
      try {
        const project = await projectOf(run);
        const from = new Date().toISOString();
        const seen = await events[options.event]!.look(gitHubFor(run, project, repositories, {}), options.match).catch((error) => {
          // Somebody has to correct the file of the project before anvil knows what to wait for.
          if (error instanceof WorkflowError) return { stuck: error.message };
          throw error;
        });
        if ("outputs" in seen) {
          await call("settle_recipe_wait", { ...at, p_result: { outputs: seen.outputs, artifacts: [], answered_by: options.event } });
        } else {
          await call("mark_recipe_wait", { ...at, p_stuck: seen.stuck, p_looked_at: from });
        }
      } catch (error) {
        console.error("An event could not be read", run.id, reasonOf(error));
      }
    }),
  );
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : "unknown");

// Asks until the database answers, or until the lease is over and the run can be taken anyway.
async function release(run: RecipeRun, until: string, reason: string) {
  for (let tried = 1; Date.now() < Date.parse(until); tried += 1) {
    try {
      await call("release_recipe_run", { p_run_id: run.id, p_until: until, p_error: reason });
      return;
    } catch (error) {
      if (tried === 1) console.error("A recipe run keeps its lease for now", run.id, reasonOf(error));
      await new Promise((resolve) => setTimeout(resolve, RELEASE_AGAIN_MS));
    }
  }
}

// Goes on with every run that can. repository is the one that something happened in, if that is known, and event what.
export async function advanceRecipes(repository?: string, event?: string) {
  const connected = connection();
  if (!connected) return;
  // What is waited for is looked for again the next time, and the runs that can go on do not depend on it.
  await lookForEvents(connected.repositories, repository, event).catch((error) => console.error("The events could not be looked for", reasonOf(error)));
  // Each run that could not go on is due again, but for whoever asks next.
  const stopped: string[] = [];
  for (;;) {
    const until = new Date(Date.now() + LEASE_MS).toISOString();
    const [run] = await call<RecipeRun[]>("take_recipe_run", { p_until: until, p_except: stopped });
    if (!run) break;
    try {
      await pass(run, connected.repositories).catch((error) => {
        if (!(error instanceof RecipeError)) throw error;
        return save(run, "failed", { p_failure: error.message, p_failed_step: error.step });
      });
    } catch (error) {
      console.error("A recipe run could not go on", run.id, reasonOf(error));
      stopped.push(run.id);
      // On its own, so that the other runs go on meanwhile, and the function stays until it is done.
      later(() => release(run, until, reasonOf(error)));
    }
  }
  await connected.router.dispatch();
  await deliverDue();
}
