// Everything of anvil that runs next to a script, inside its engine: the verbs, the order of the jobs, the check of the
// inputs, and the actions a script can import from "anvil". The build keeps this file as text, and each saved version
// of a recipe keeps the text it was saved with, so a later one never changes a run. It can therefore import nothing,
// and has to stay plain JavaScript once its types are gone.
import type { RecipeEvent, Result } from "./engine.js";
import type { MachineCode, Outputs, Permissions, RecipeInput, ThreadOptions, WaitOptions } from "./shape.js";
import type { GitHub } from "./tools.js";

type Tools = { github: GitHub; now: number; random: number };
type StepCode = ((tools: Tools) => Promise<{ outputs: Outputs }> | { outputs: Outputs }) | MachineCode;
type Verbs = {
  thread(name: string, options: ThreadOptions): Promise<Result>;
  step(name: string, code: StepCode): Promise<Result>;
  wait(name: string, options: WaitOptions): Promise<Result>;
};
type Context = Verbs & { input: Outputs; event: RecipeEvent | null; needs: Record<string, Outputs> };
type Recipe = {
  title: string;
  asked?(input: Outputs): string;
  inputs?: Record<string, RecipeInput>;
  jobs: Record<string, { needs?: string[]; permissions?: Permissions; run(context: Context): Promise<{ outputs: Outputs }> }>;
};
type Order =
  | { do: "describe" }
  | { do: "begin"; inputs: Outputs }
  | { do: "run"; input: Outputs; event: RecipeEvent | null };

declare const globalThis: { send?(message: string): void; receive?(replies: string): void; Date: DateConstructor; Math: Math };

const send = globalThis.send!;
delete globalThis.send;
const tell = (message: unknown) => send(JSON.stringify(message));

// A script runs again from its first line each time something it waited for is there, and has to do the same again.
function refuse(what: string): never {
  throw new Error(
    `${what} would say something else each time anvil runs this script again. Use the now and random that a step gets, and return what you need: step("name", async ({ now, random }) => ({ outputs: { at: now } }))`,
  );
}
const RealDate = Date;
globalThis.Date = new Proxy(RealDate, {
  apply: () => refuse("Date()"),
  construct: (target, given) => (given.length ? Reflect.construct(target, given) : refuse("new Date()")),
  get: (target, key) => (key === "now" ? () => refuse("Date.now()") : Reflect.get(target, key)),
});
RealDate.prototype.constructor = globalThis.Date;
Math.random = () => refuse("Math.random()");

// What a script threw. An error of the language says where it was, and one that somebody wrote says enough.
function describe(error: unknown) {
  if (!(error instanceof Error)) return String(error);
  const line = /recipe\.js:(\d+)/.exec(error.stack ?? "")?.[1];
  return error.name === "Error" ? error.message : `${error.name}: ${error.message}${line ? ` (line ${line} of the script)` : ""}`;
}

const blank = (value: unknown) =>
  value === undefined || value === null || (typeof value === "string" && !value.trim()) || (Array.isArray(value) && !value.length);

function wrongWith(field: RecipeInput, value: unknown): string | null {
  const fits = (text: unknown) => {
    if (typeof text !== "string" || !text.trim()) return "must be text";
    if (!("pattern" in field) || !field.pattern || new RegExp(field.pattern).test(text)) return null;
    return field.pattern_error ?? `must match ${field.pattern}`;
  };
  switch (field.type) {
    case "text":
      return fits(value);
    case "list": {
      if (!Array.isArray(value)) return "must be a list of texts";
      const at = value.findIndex((item) => fits(item));
      return at < 0 ? null : `number ${at + 1} of the list: ${fits(value[at])}`;
    }
    case "choice":
      return typeof value === "string" && Object.hasOwn(field.options, value) ? null : `must be one of: ${Object.keys(field.options).join(", ")}`;
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) return "must be a number";
      if (field.min !== undefined && value < field.min) return `must be at least ${field.min}`;
      return field.max !== undefined && value > field.max ? `must be at most ${field.max}` : null;
    case "switch":
      return typeof value === "boolean" ? null : "must be true or false";
    case "json":
      return null;
  }
}

const trimmed = (value: unknown): unknown => (typeof value === "string" ? value.trim() : value);

function readInputs(fields: Record<string, RecipeInput>, given: Outputs) {
  const problems: { input: string; message: string }[] = [];
  const inputs: Outputs = {};
  for (const name of Object.keys(given)) {
    if (!Object.hasOwn(fields, name)) problems.push({ input: name, message: `there is no such input. The inputs are: ${Object.keys(fields).join(", ") || "none"}` });
  }
  for (const [name, field] of Object.entries(fields)) {
    const value = blank(given[name]) ? field.default : given[name];
    if (value === undefined) {
      if (!field.optional) problems.push({ input: name, message: "is missing" });
      continue;
    }
    const wrong = wrongWith(field, value);
    if (wrong) problems.push({ input: name, message: wrong });
    else inputs[name] = field.type === "list" ? (value as unknown[]).map(trimmed) : field.type === "text" ? trimmed(value) : value;
  }
  return { inputs, problems };
}

function describeRecipe(recipe: Recipe) {
  const definition = JSON.parse(
    JSON.stringify(recipe, (_key, value: unknown) => (typeof value === "function" ? "function" : value instanceof RegExp ? value.source : value)) ?? "null",
  ) as Recipe | null;
  const problems: { input: string; message: string }[] = [];
  // The form of the rest is checked outside, which also says what is wrong with an input that is no input at all.
  for (const [input, field] of Object.entries(definition?.inputs ?? {})) {
    if (typeof field !== "object" || field === null) continue;
    try {
      if ("pattern" in field && field.pattern) new RegExp(field.pattern);
      const wrong = field.default === undefined || blank(field.default) ? null : wrongWith(field, field.default);
      if (wrong) problems.push({ input, message: `its default ${wrong}` });
    } catch (error) {
      problems.push({ input, message: describe(error) });
    }
  }
  return { definition, problems };
}

function askedOf(recipe: Recipe, inputs: Outputs) {
  if (recipe.asked) return String(recipe.asked(inputs));
  return String(Object.values(inputs).find((value) => typeof value === "string") ?? recipe.title);
}

const open = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
let last = 0;
const ask = (message: Record<string, unknown>) =>
  new Promise<unknown>((resolve, reject) => {
    open.set((last += 1), { resolve, reject });
    tell({ id: last, ...message });
  });

globalThis.receive = (replies) => {
  for (const { id, value, error } of JSON.parse(replies) as { id: number; value?: unknown; error?: string }[]) {
    const waiting = open.get(id);
    open.delete(id);
    if (error === undefined) waiting?.resolve(value);
    else waiting?.reject(new Error(error));
  }
};

async function runJobs(recipe: Recipe, input: Outputs, event: RecipeEvent | null) {
  const failedAt = new Map<unknown, string>();
  // The last result each job got. What the script does with a result can fail too.
  const reached = new Map<string, string>();
  const failsAt = (error: unknown, id?: string) => {
    if (id && !failedAt.has(error)) failedAt.set(error, id);
    return error;
  };

  function verbsOf(job: string): Verbs {
    const verb = async (kind: string, name: string, rest: Record<string, unknown>) => {
      const id = `${job}/${name}`;
      const result = await ask({ kind, job, name: String(name), ...rest }).catch((error) => {
        throw failsAt(error, id);
      });
      reached.set(job, id);
      return result as Result;
    };
    return {
      thread: (name, options) => verb("thread", name, { options }),
      wait: (name, options) => verb("wait", name, { options }),
      async step(name, code) {
        if (typeof code !== "function") return verb("machine", name, { options: code });
        const id = `${job}/${name}`;
        const at = { job, name };
        const { result, now, random } = (await verb("step", name, {})) as unknown as { result?: Result; now: number; random: number };
        if (result) return result;
        const github: GitHub = {
          read: (argument) => ask({ kind: "github", ...at, method: "read", argument }),
          defaultBranch: () => ask({ kind: "github", ...at, method: "defaultBranch" }) as Promise<string>,
          change: (argument) => ask({ kind: "github", ...at, method: "change", argument }) as ReturnType<GitHub["change"]>,
        };
        try {
          const made = await code({ github, now, random });
          if (typeof made?.outputs !== "object") throw new Error(`The step ${id} has to return { outputs: { ... } }`);
          return await verb("save", name, { outputs: made.outputs });
        } catch (error) {
          throw failsAt(error, id);
        }
      },
    };
  }

  const running = new Map<string, Promise<Outputs>>();
  function outputsOf(name: string): Promise<Outputs> {
    const known = running.get(name);
    if (known) return known;
    const job = recipe.jobs[name]!;
    const started = (async () => {
      const needs = Object.fromEntries(await Promise.all((job.needs ?? []).map(async (need) => [need, await outputsOf(need)] as const)));
      try {
        const made = await job.run({ input, event, needs, ...verbsOf(name) });
        if (typeof made?.outputs !== "object") throw new Error(`The job ${name} has to return { outputs: { ... } }`);
        return made.outputs;
      } catch (error) {
        throw failsAt(error, reached.get(name));
      }
    })();
    running.set(name, started);
    return started;
  }

  try {
    const outputs = Object.fromEntries(await Promise.all(Object.keys(recipe.jobs).map(async (name) => [name, await outputsOf(name)] as const)));
    tell({ kind: "end", outputs, failure: null, step: null });
  } catch (error) {
    tell({ kind: "end", outputs: null, failure: describe(error), step: failedAt.get(error) ?? null });
  }
}

export const engine = {
  open(recipe: Recipe, order: string) {
    const what = JSON.parse(order) as Order;
    if (what.do === "describe") return tell(describeRecipe(recipe));
    if (what.do === "run") return void runJobs(recipe, what.input, what.event);
    const { inputs, problems } = readInputs(recipe.inputs ?? {}, what.inputs);
    tell({ inputs, problems, asked: problems.length ? "" : askedOf(recipe, inputs) });
  },
};

const short = (commit: string) => commit.slice(0, 12);

// What a thread pushed: its branch and its commit. It is an error when the thread pushed nothing.
export function pushed({ thread_id, outputs }: Result) {
  const delivery = (outputs.delivery ?? {}) as { status?: string; branch?: string; commit?: string; message?: string };
  if (delivery.status === "published" && delivery.branch && delivery.commit) return { branch: delivery.branch, commit: delivery.commit };
  throw new Error(`Thread ${thread_id} pushed nothing: ${delivery.message ?? "it made no commit"}`);
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

// Text as base64, to hand a file to a command of a machine whatever is in it.
export function base64(text: string) {
  // One character for each byte of it.
  const bytes = unescape(encodeURIComponent(text));
  let encoded = "";
  for (let at = 0; at < bytes.length; at += 3) {
    const three = (bytes.charCodeAt(at) << 16) | ((bytes.charCodeAt(at + 1) || 0) << 8) | (bytes.charCodeAt(at + 2) || 0);
    encoded += ALPHABET[three >> 18]! + ALPHABET[(three >> 12) & 63]! + ALPHABET[(three >> 6) & 63]! + ALPHABET[three & 63]!;
  }
  const missing = (3 - (bytes.length % 3)) % 3;
  return encoded.slice(0, encoded.length - missing) + "=".repeat(missing);
}

const headOf = async (github: GitHub, branch: string) => ((await github.read(`git/ref/heads/${branch}`)) as { object: { sha: string } }).object.sha;

export async function openPr({ step }: Pick<Verbs, "step">, { branch, base, title, body }: { branch: string; base?: string; title: string; body: string }) {
  return step("open-pr", async ({ github }) => {
    const target = base ?? (await github.defaultBranch());
    const { pullRequestUrl } = await github.change({ kind: "open-pull-request", branch, base: target, title, body });
    return { outputs: { url: pullRequestUrl, number: Number(pullRequestUrl?.split("/").at(-1)), branch, base: target } };
  });
}

export async function mergePr({ step }: Pick<Verbs, "step">, { pr, commit }: { pr: Result; commit: string }) {
  return step("merge-pr", async ({ github }) => {
    const { number, branch } = pr.outputs as { number: number; branch: string };
    const merged = await github.change({ kind: "merge-pull-request", number, commit });
    if (merged.refused) throw new Error(`GitHub did not merge the pull request: ${merged.refused}`);
    await github.change({ kind: "delete-branch", branch });
    return { outputs: { ...pr.outputs, merged: true, commit: merged.commit } };
  });
}

export async function pushMain({ step }: Pick<Verbs, "step">, { commit }: { commit: string }) {
  return step("push-main", async ({ github }) => {
    const branch = await github.defaultBranch();
    // If the branch moved, anvil brings the commit up to date in this step and says which one landed. See land.ts.
    const landed = await github.change({ kind: "forward-branch", branch, commit });
    if (landed.refused) throw new Error(`${branch} did not take the commit: ${landed.refused}`);
    return { outputs: { branch, commit: landed.commit } };
  });
}

// CI of most projects runs on pull requests, so what has to be checked gets one of its own. Deleting the branch closes it.
async function stageCommit(github: GitHub, { commit, base }: { commit: string; base: string }) {
  const branch = `anvil-staging/${short(commit)}`;
  await github.change({ kind: "create-branch", branch, commit });
  const { pullRequestUrl } = await github.change({
    kind: "open-pull-request",
    branch,
    base,
    title: `Check ${short(commit)} before it goes to ${base}`,
    body: "anvil opened this only to run CI, and closes it by itself.",
  });
  return { branch, url: pullRequestUrl };
}

export async function checkCommit({ step, wait }: Pick<Verbs, "step" | "wait">, { commit, base }: { commit: string; base?: string }) {
  const { outputs: staged } = await step("stage-commit", async ({ github }) => ({
    outputs: { commit, ...(await stageCommit(github, { commit, base: base ?? (await github.defaultBranch()) })) },
  }));
  const ci = await wait("ci", { event: "github.checks", match: { sha: commit } });
  await discard({ step }, { name: "unstage-commit", branches: [String(staged.branch)] });
  if (ci.outputs.conclusion !== "success") throw new Error(`CI did not pass for ${commit}:\n${ci.outputs.summary}`);
}

// Deletes branches that only carried work from one step to the next. Their pull requests close with them.
export async function discard({ step }: Pick<Verbs, "step">, { name = "discard", branches }: { name?: string; branches: string[] }) {
  return step(name, async ({ github }) => {
    for (const branch of branches) await github.change({ kind: "delete-branch", branch });
    return { outputs: { deleted: branches } };
  });
}

type Entry = { branch: string; commit: string };

// The queue is a list of branches in the repository, one for each commit, in the order they arrived.
const queueOf = (target: string) => `anvil-queue/${target}/`;

async function queued(github: GitHub, target: string): Promise<Entry[]> {
  const refs = (await github.read(`git/matching-refs/heads/${queueOf(target)}`)) as { ref: string; object: { sha: string } }[];
  return refs
    .map((entry) => ({ branch: entry.ref.replace("refs/heads/", ""), commit: entry.object.sha }))
    .filter(({ branch }) => !branch.slice(queueOf(target).length).includes("/"))
    .sort((a, b) => a.branch.localeCompare(b.branch));
}

export async function enqueue({ step }: Pick<Verbs, "step">, { commit, target }: { commit: string; target?: string }) {
  return step("enqueue", async ({ github, now }) => {
    const base = target ?? (await github.defaultBranch());
    const known = (await queued(github, base)).find((entry) => entry.commit === commit);
    const branch = known?.branch ?? `${queueOf(base)}${now}-${short(commit)}`;
    if (!known) await github.change({ kind: "create-branch", branch, commit });
    return { outputs: { target: base, branch, commit } };
  });
}

type Stage = {
  target: string;
  commit: string | null;
  staging: { branch: string; url: string | null } | null;
  group: Entry[];
  rejected: (Entry & { reason: string })[];
};

async function stageGroup(github: GitHub, given: string | undefined, size: number): Promise<Stage> {
  const target = given ?? (await github.defaultBranch());
  const nothing: Stage = { target, commit: null, staging: null, group: [], rejected: [] };
  const entries = (await queued(github, target)).slice(0, size);
  const [first] = entries;
  if (!first) return nothing;

  const head = await headOf(github, target);
  const work = `anvil-work/${short(head)}-${short(first.commit)}`;
  await github.change({ kind: "delete-branch", branch: work });
  await github.change({ kind: "create-branch", branch: work, commit: head });
  const group: Stage["group"] = [];
  const rejected: Stage["rejected"] = [];
  let commit = head;
  for (const next of entries) {
    const merged = await github.change({ kind: "merge-into-branch", branch: work, commit: next.commit });
    if (merged.commit === commit) {
      rejected.push({ ...next, reason: "The target already has it" });
      await github.change({ kind: "delete-branch", branch: next.branch });
    } else if (merged.commit) {
      group.push(next);
      commit = merged.commit;
    } else if (group.length) {
      // It conflicts with the group and not with the target, so it gets its own turn after this one.
      break;
    } else {
      rejected.push({ ...next, reason: merged.refused ?? "It could not be merged" });
      await github.change({ kind: "delete-branch", branch: next.branch });
    }
  }
  const staging = group.length ? await stageCommit(github, { commit, base: target }) : null;
  await github.change({ kind: "delete-branch", branch: work });
  return { target, commit: staging && commit, staging, group, rejected };
}

// Merges up to max commits together, checks them once, and moves the target to exactly what was checked.
export async function mergeQueue({ step, wait }: Pick<Verbs, "step" | "wait">, { target, max }: { target?: string; max: number }) {
  const landed: Stage["group"] = [];
  const rejected: Stage["rejected"] = [];
  let size = max;
  for (let round = 1; ; round++) {
    const staged = (await step(`stage-${round}`, async ({ github }) => ({ outputs: await stageGroup(github, target, size) }))).outputs as Stage;
    rejected.push(...staged.rejected);
    const { commit, staging, group } = staged;
    if (!commit || !staging) {
      if (staged.rejected.length) continue;
      return { outputs: { target: staged.target, rounds: round - 1, landed, rejected } };
    }

    const ci = await wait(`ci-${round}`, { event: "github.checks", match: { sha: commit } });
    const passed = ci.outputs.conclusion === "success";
    const reject = !passed && group.length === 1;
    const settled = await step(`settle-${round}`, async ({ github }) => {
      const moved = passed ? (await github.change({ kind: "forward-branch", branch: staged.target, commit })).refused : null;
      if (reject || (passed && !moved)) {
        for (const { branch } of group) await github.change({ kind: "delete-branch", branch });
      }
      await github.change({ kind: "delete-branch", branch: staging.branch });
      return { outputs: { result: moved ? "moved" : passed ? "landed" : reject ? "rejected" : "split", commit } };
    });
    if (settled.outputs.result === "landed") landed.push(...group);
    if (reject) rejected.push(...group.map((item) => ({ ...item, reason: `CI failed: ${ci.outputs.summary}` })));
    size = settled.outputs.result === "split" ? Math.ceil(group.length / 2) : max;
  }
}
