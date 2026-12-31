import type { z } from "zod";
import type { Model, RunsOn, Setup } from "@anvil/protocol";

export type Outputs = Record<string, unknown>;

export type StoredArtifact = {
  id: string;
  thread_id: string;
  name: string;
  type: string;
  size: number;
  sha256: string;
};

export type Result = {
  outputs: Outputs;
  artifacts: StoredArtifact[];
  response?: string;
  thread_id?: string;
  answered_by?: string;
};

type ThreadOptions = {
  prompt: string;
  title?: string;
  access?: "none" | "read" | "write";
  model?: Model;
  continue?: string;
};

// Commands on a machine of their own, without an agent.
type MachineCode = { runsOn: RunsOn; setup: Setup[]; commands: string[]; artifacts: string[] };

export type WaitOptions =
  // Whoever started the run answers, unless it is for the owner: then no bot can. note_for names the choices that mean
  // nothing without a note.
  | { ask: string; choices: string[]; for?: "owner"; note_for?: string[]; show?: StoredArtifact[] }
  | { event: string; match: Record<string, string> };

export type Permissions = Record<string, string[]>;
type Key = { job: string; name: string };

type StepCode<Tools> = ((tools: Tools) => Promise<{ outputs: Outputs }>) | MachineCode;

export type Verbs<Tools> = {
  thread(name: string, options: ThreadOptions): Promise<Result>;
  step(name: string, code: StepCode<Tools>): Promise<Result>;
  wait(name: string, options: WaitOptions): Promise<Result>;
};

export type RecipeEvent = { recipe_run_id: string; recipe: string; inputs: Outputs; outputs: Outputs };

type JobContext<Tools, Input> = Verbs<Tools> & {
  input: Input;
  event: RecipeEvent | null;
  needs: Record<string, Outputs>;
};

type Job<Tools, Input> = {
  needs?: string[];
  permissions?: Permissions;
  run(context: JobContext<Tools, Input>): Promise<{ outputs: Outputs }>;
};

export type Recipe<Tools, Input = Outputs> = {
  name: string;
  version: number;
  // For people: a name, one sentence, what a run was asked in their words, and what its steps are called, in the order
  // they come. Steps in one entry run at the same time. A step is named job/name, without the number of its round.
  title: string;
  description: string;
  asked(input: Input): string;
  steps: { names: Record<string, string>; sometimes?: true }[];
  // The meta of each input is what its field on the screen says, see InputMeta.
  input: z.ZodType<Input>;
  on?: { recipe: string; state: "done" };
  concurrency?: { group: string; limit: number };
  jobs: Record<string, Job<Tools, Input>>;
};

export type InputMeta = {
  title: string;
  description?: string;
  // Text of more than one line.
  long?: true;
  // What each choice is called.
  words?: Record<string, string>;
  // Shown in the empty field.
  example?: string;
  // Taken from a thread that pushed its work, when the person picks one.
  from?: "branch" | "commit" | "thread" | "title";
};

export type StoredRecord = Key & {
  state: "pending" | "done" | "failed";
  result: Result | null;
  error: string | null;
};

export interface Host<Tools> {
  tools(permissions: Permissions): Tools;
  startThread(key: Key, options: ThreadOptions): Promise<void>;
  startMachine(key: Key, code: MachineCode): Promise<void>;
  saveStep(key: Key, result: Result): Promise<void>;
  addWait(key: Key, options: WaitOptions): Promise<void>;
}

type Outcome =
  | { state: "done"; outputs: Record<string, Outputs> }
  // step is where it failed, as job/name, if it was at one.
  | { state: "failed"; failure: string; step: string | null }
  | { state: "open" };

const NAME = /^[a-z0-9][a-z0-9-]*$/;
const forever = new Promise<never>(() => {});
const turn = () => new Promise((resolve) => setImmediate(resolve));
const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

// Runs the script from its first line. A verb that already has a result returns it, and one that has none starts and
// holds its job. The pass ends when every job ended or is held. Code outside a step must therefore not do any I/O.
export async function advance<Tools, Input>(
  recipe: Recipe<Tools, Input>,
  { input, event, records }: { input: Input; event: RecipeEvent | null; records: StoredRecord[] },
  host: Host<Tools>,
): Promise<Outcome> {
  const stored = new Map(records.map((record) => [`${record.job}/${record.name}`, record]));
  const used = new Set<string>();
  const working = new Set<Promise<unknown>>();
  let broken: { error: unknown } | null = null;
  const failedAt = new Map<unknown, string>();
  // The last result each job got. What the script does with a result can fail too.
  const reached = new Map<string, string>();
  const failsAt = (error: unknown, id?: string) => {
    if (id && !failedAt.has(error)) failedAt.set(error, id);
    return error;
  };

  async function track<T>(work: Promise<T>) {
    working.add(work);
    try {
      return await work;
    } finally {
      working.delete(work);
    }
  }

  // An error of anvil itself is not a result of the recipe: the pass is abandoned and runs again later.
  const keep = (work: Promise<void>) =>
    track(work).catch((error) => {
      broken ??= { error };
      return forever;
    });

  async function verb(key: Key, start: () => Promise<Result>) {
    const id = `${key.job}/${key.name}`;
    if (!NAME.test(key.name)) throw new Error(`${id} is not a valid name`);
    if (used.has(id)) throw new Error(`${id} is used twice`);
    used.add(id);
    const record = stored.get(id);
    if (!record) return start();
    if (record.state === "pending") return forever;
    if (record.state === "failed" || !record.result) throw failsAt(new Error(record.error ?? `${id} has no result`), id);
    reached.set(key.job, id);
    return record.result;
  }

  const hold = async (work: Promise<void>) => {
    await keep(work);
    return forever;
  };

  const verbsOf = (job: string, permissions: Permissions): Verbs<Tools> => ({
    thread: (name, options) => verb({ job, name }, () => hold(host.startThread({ job, name }, options))),
    wait: (name, options) => verb({ job, name }, () => hold(host.addWait({ job, name }, options))),
    step: (name, code) =>
      verb({ job, name }, async () => {
        if (typeof code !== "function") return hold(host.startMachine({ job, name }, code));
        const { outputs } = await track(code(host.tools(permissions))).catch((error) => {
          throw failsAt(error, `${job}/${name}`);
        });
        const result: Result = { outputs, artifacts: [] };
        await keep(host.saveStep({ job, name }, result));
        reached.set(job, `${job}/${name}`);
        return result;
      }),
  });

  const running = new Map<string, Promise<Outputs>>();
  const jobOutputs = (name: string): Promise<Outputs> => {
    const known = running.get(name);
    if (known) return known;
    const job = recipe.jobs[name];
    if (!job) throw new Error(`There is no job named ${name}`);
    const started = (async () => {
      const wanted = job.needs ?? [];
      const needs = Object.fromEntries(
        await Promise.all(wanted.map(async (need) => [need, await jobOutputs(need)] as const)),
      );
      const { outputs } = await job.run({ input, event, needs, ...verbsOf(name, job.permissions ?? {}) }).catch((error) => {
        throw failsAt(error, reached.get(name));
      });
      return outputs;
    })();
    running.set(name, started);
    return started;
  };

  let outcome: Outcome = { state: "open" };
  Promise.all(Object.keys(recipe.jobs).map(async (name) => [name, await jobOutputs(name)] as const)).then(
    (all) => (outcome = { state: "done", outputs: Object.fromEntries(all) }),
    (error) => (outcome = { state: "failed", failure: describe(error), step: failedAt.get(error) ?? null }),
  );
  for (;;) {
    await turn();
    if (!working.size) break;
    await Promise.allSettled(working);
  }
  if (broken) throw (broken as { error: unknown }).error;
  return outcome;
}
