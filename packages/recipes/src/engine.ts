import { z } from "zod";
import { land } from "./land.js";
import { openScript, ScriptError, type Code } from "./sandbox.js";
import { NAME, request, verbs, type Definition, type MachineCode, type Outputs, type Permissions, type Request, type StoredArtifact, type ThreadOptions, type ToolCall, type WaitOptions } from "./shape.js";
import type { GitHub } from "./tools.js";

export type Result = {
  outputs: Outputs;
  artifacts: StoredArtifact[];
  response?: string;
  thread_id?: string;
  answered_by?: string;
};

type Key = { job: string; name: string };

export type RecipeEvent = { recipe_run_id: string; recipe: string; inputs: Outputs; outputs: Outputs };

export type StoredRecord = Key & {
  state: "pending" | "done" | "failed";
  result: Result | null;
  error: string | null;
};

export interface Host {
  github(permissions: Permissions): GitHub;
  startThread(key: Key, options: ThreadOptions): Promise<void>;
  startMachine(key: Key, code: MachineCode): Promise<void>;
  saveStep(key: Key, result: Result): Promise<void>;
  addWait(key: Key, options: WaitOptions): Promise<void>;
  // Calls a tool of the MCP server of anvil. refused is an answer too: the tool said no, and would say it again.
  callTool(key: Key, call: ToolCall): Promise<{ outputs: Outputs } | { refused: string }>;
}

const ending = z.object({ kind: z.literal("end"), outputs: z.record(z.string(), verbs.outputs).nullable(), failure: z.string().nullable(), step: z.string().nullable() });

type Outcome =
  | { state: "done"; outputs: Record<string, Outputs> }
  // step is where it failed, as job/name, if it was at one.
  | { state: "failed"; failure: string; step: string | null }
  | { state: "open" };

// Where helpers.ts keeps what a review gate said in each round.
const GATE = /^_gate(-\d+)?$/;
const HELD = Symbol("held");
const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

function checked<Shape extends z.ZodType>(shape: Shape, given: unknown, id: string): z.output<Shape> {
  const read = shape.safeParse(given);
  if (read.success) return read.data;
  throw new Error(`${id} was not given what it needs:\n${z.prettifyError(read.error)}`);
}

// An error of anvil itself, which is not a result of the recipe. A host throws it where a script would otherwise take
// the error for an answer.
export class Broken extends Error {
  constructor(cause: unknown) {
    super("anvil could not go on", { cause });
  }
}
const keep = <T>(work: Promise<T>) =>
  work.catch((error) => {
    throw new Broken(error);
  });

// Runs the script from its first line. A verb that already has a result returns it, and one that has none starts and
// holds its job. The pass ends when every job ended or is held. Code outside a step must therefore not do any I/O.
export async function advance(
  { definition, ...code }: Code & { definition: Pick<Definition, "jobs"> },
  { input, event, records }: { input: Outputs; event: RecipeEvent | null; records: StoredRecord[] },
  host: Host,
): Promise<Outcome> {
  const stored = new Map(records.map((record) => [`${record.job}/${record.name}`, record]));
  const used = new Set<string>();
  const stepping = new Set<string>();
  // How often each step put a commit on a branch in this pass.
  const landings = new Map<string, number>();

  function resultOf({ job, name }: Key) {
    const id = `${job}/${name}`;
    if (!NAME.test(name) && !GATE.test(name)) throw new Error(`${id} is not a valid name: only a-z, 0-9 and -`);
    if (used.has(id)) throw new Error(`${id} is used twice. Each name can be used once in a job, so a loop adds its number`);
    used.add(id);
    const record = stored.get(id);
    if (!record) return null;
    if (record.state === "pending") return HELD;
    if (record.state === "failed" || !record.result) throw new Error(record.error ?? `${id} has no result`);
    return record.result;
  }

  async function handle(asked: Request): Promise<unknown> {
    const key = { job: asked.job, name: asked.name };
    const id = `${asked.job}/${asked.name}`;
    if (asked.kind === "github") {
      if (!stepping.has(id)) throw new Error("github is only there while the step that got it runs");
      const { jobs } = definition;
      const job = Object.hasOwn(jobs, asked.job) ? jobs[asked.job] : undefined;
      const github = host.github(job?.permissions ?? {});
      if (asked.method === "defaultBranch") return github.defaultBranch();
      if (asked.method === "read") return github.read(checked(z.string(), asked.argument, `github.read in ${id}`));
      const change = checked(verbs.change, asked.argument, `github.change in ${id}`);
      // Whatever the step is called. Counted first, so that two landings of one step never share their parts.
      if (change.kind !== "forward-branch" && change.kind !== "merge-into-branch" && change.kind !== "merge-pull-request") return github.change(change);
      const count = (landings.get(id) ?? 0) + 1;
      landings.set(id, count);
      // A script also merges into branches of its own, where nothing lands.
      if (change.kind === "merge-into-branch" && job?.uses !== "anvil/merge" && change.branch !== (await github.defaultBranch())) return github.change(change);
      const landed = await land(github, change, {
        step: count > 1 ? `${asked.name}-also-${count}` : asked.name,
        has: (name) => stored.has(`${asked.job}/${name}`),
        async keep(name, make) {
          const known = resultOf({ job: asked.job, name });
          if (known && known !== HELD) return known.outputs;
          const outputs = await make();
          await keep(host.saveStep({ job: asked.job, name }, { outputs, artifacts: [] }));
          return outputs;
        },
        async run(name, start) {
          const part = { job: asked.job, name };
          const record = stored.get(`${asked.job}/${name}`);
          if (record?.state === "failed") return { failed: record.error ?? `${asked.job}/${name} has no result` };
          const known = resultOf(part);
          if (!known) {
            if ("thread" in start) await keep(host.startThread(part, start.thread));
            else if ("machine" in start) await keep(host.startMachine(part, start.machine));
            else await keep(host.addWait(part, start.wait));
          }
          return known === HELD ? null : known;
        },
      });
      return landed ?? HELD;
    }
    if (asked.kind === "save") {
      if (!stepping.delete(id)) throw new Error(`${id} is not running`);
      const result: Result = { outputs: checked(verbs.outputs, asked.outputs, `outputs of ${id}`), artifacts: [] };
      await keep(host.saveStep(key, result));
      return result;
    }
    const known = resultOf(key);
    if (known === HELD) return HELD;
    if (asked.kind === "step") {
      if (!known) stepping.add(id);
      return known ? { result: known } : { now: Date.now(), random: Math.random() };
    }
    if (known) return known;
    if (asked.kind === "tool") {
      const said = await keep(host.callTool(key, checked(verbs.tool, asked.options, id)));
      const result: Result = { outputs: "refused" in said ? { passed: false, feedback: said.refused } : said.outputs, artifacts: [] };
      await keep(host.saveStep(key, result));
      return result;
    }
    if (asked.kind === "thread") await keep(host.startThread(key, checked(verbs.thread, asked.options, id)));
    else if (asked.kind === "machine") await keep(host.startMachine(key, checked(verbs.machine, asked.options, id)));
    else await keep(host.addWait(key, checked(verbs.wait, asked.options, id)));
    return HELD;
  }

  let outcome: Outcome = { state: "open" };
  let broken: { error: unknown } | null = null;
  const working = new Set<Promise<void>>();
  const replies: { id: number; value?: unknown; error?: string }[] = [];
  // Whether something the run started, or a wait, will let it go on.
  let held = false;

  function hear(message: unknown) {
    const end = ending.safeParse(message);
    if (end.success) {
      const { outputs, failure, step } = end.data;
      outcome = failure === null ? { state: "done", outputs: outputs ?? {} } : { state: "failed", failure, step };
      return;
    }
    const asked = request.parse(message);
    const work = handle(asked)
      .then(
        (value) => {
          if (value === HELD) held = true;
          else replies.push({ id: asked.id, value });
        },
        (error) => {
          if (error instanceof Broken) broken ??= { error: error.cause };
          else replies.push({ id: asked.id, error: describe(error) });
        },
      )
      .finally(() => working.delete(work));
    working.add(work);
  }

  try {
    const script = await openScript(code, { do: "run", input, event }, hear);
    while (working.size || replies.length) {
      if (replies.length) script.reply(replies.splice(0));
      else await Promise.race(working);
    }
  } catch (error) {
    // What it had already started is stored first, so that nothing goes on without its run.
    await Promise.all(working);
    if (!(error instanceof ScriptError)) throw error;
    if (!broken) return { state: "failed", failure: error.message, step: null };
  }
  // The pass is abandoned and runs again later.
  if (broken) throw (broken as { error: unknown }).error;
  if ((outcome as Outcome).state === "open" && !held) {
    return { state: "failed", failure: "The script waits for something that never comes: a promise that is no thread, step or wait", step: null };
  }
  return outcome;
}
