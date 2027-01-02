import { agents, computeTypes, efforts, modelNames, openCodeModel, type RepositoryChange } from "@anvil/protocol";
import { z } from "zod";
import { events } from "./events.js";

// What a recipe declares and what its script asks for, as they cross from the engine it runs in. Everything a script
// says is checked here, because a bot wrote it.
export const NAME = /^[a-z0-9][a-z0-9-]*$/;

const text = z.string().trim().min(1);
const about = {
  // What its field on the screen says. An input without a title is not for people and keeps its default.
  title: text.optional(),
  description: text.optional(),
  // Shown in the empty field.
  example: text.optional(),
  // Taken from a thread that pushed its work, when the person picks one.
  from: z.enum(["branch", "commit", "thread", "title"]).optional(),
  // Without this and without a default, a run cannot start without it.
  optional: z.boolean().optional(),
};
// pattern is a regular expression, and pattern_error says it in words.
const written = { long: z.boolean().optional(), pattern: text.optional(), pattern_error: text.optional() };

const input = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text"), ...about, ...written, default: z.string().optional() }),
  z.strictObject({ type: z.literal("list"), ...about, ...written, default: z.array(z.string()).optional() }),
  // Each value with what a person reads for it.
  z.strictObject({ type: z.literal("choice"), ...about, options: z.record(text, text), default: z.string().optional() }),
  z.strictObject({ type: z.literal("number"), ...about, min: z.number().optional(), max: z.number().optional(), default: z.number().optional() }),
  z.strictObject({ type: z.literal("switch"), ...about, default: z.boolean().optional() }),
  z.strictObject({ type: z.literal("json"), ...about, default: z.unknown().optional() }),
]);
export type RecipeInput = z.output<typeof input>;

const permissions = z.strictObject({ github: z.array(z.enum(["contents:write", "pull_requests:write"])) });
export type Permissions = Partial<z.output<typeof permissions>>;

// What a job has to declare for each change to GitHub.
export const NEEDED: Record<RepositoryChange["kind"], NonNullable<Permissions["github"]>> = {
  "create-branch": ["contents:write"],
  "merge-into-branch": ["contents:write"],
  "forward-branch": ["contents:write"],
  "delete-branch": ["contents:write"],
  "open-pull-request": ["pull_requests:write"],
  "close-pull-request": ["pull_requests:write"],
  "merge-pull-request": ["contents:write", "pull_requests:write"],
};

// A function crosses as this word.
const code = z.literal("function", { error: "must be a function" });

// Makes a job a gate: while it returns passed: false, the work goes back to the job in goto, and what needs the gate waits.
const onFail = z.strictObject({
  goto: z.string().regex(NAME),
  // What happens when a round finds the same as an earlier one. Without it, "escalate".
  on_stall: z.enum(["escalate", "ask"]).optional(),
  // Who is asked then, as in a wait.
  for: z.literal("owner").optional(),
});
export type OnFail = z.output<typeof onFail>;

// What a gate decided in a round, as _loop in the outputs of its step _gate. escalated says that the next round has to go
// another way, because this one found the same as an earlier one. Only a defect sends the work back. With could_not_verify,
// missing says what the check lacked.
export type Answer = "pass" | "defect" | "could_not_verify";
export type GateResult = {
  round: number;
  goto: string;
  verdict: Answer;
  passed: boolean;
  feedback: string | null;
  summary: string | null;
  findings: string[];
  missing: string[];
  stalled: boolean;
  escalated: boolean;
};

// Commands on a machine of their own, without an agent.
const place = {
  runsOn: z.enum(Object.keys(computeTypes) as (keyof typeof computeTypes)[]),
  setup: z.array(z.enum(["docker"])),
  artifacts: z.array(text),
};
const machine = z.strictObject({ runsOn: place.runsOn, setup: place.setup.default([]), commands: z.array(text).min(1), artifacts: place.artifacts.default([]) });
export type MachineCode = z.output<typeof machine>;

const event = z.strictObject({ event: z.enum(Object.keys(events)), match: z.record(z.string(), z.string()) }).superRefine(({ event: name, match }, { addIssue }) => {
  for (const { path, message } of events[name]!.match.safeParse(match).error?.issues ?? []) addIssue({ code: "custom", path: ["match", ...path], message });
});

const tool = z.strictObject({ tool: text, arguments: z.record(z.string(), z.unknown()).default({}) });
export type ToolCall = z.output<typeof tool>;

const commands = z.union([text, z.array(text).min(1)], { error: "must be a function, a command or a list of commands" });
const onto = z.strictObject({ commit: text.optional(), branch: text.optional() });

// What a job can use instead of code, each with what it takes in with. See automate in helpers.ts for what they do.
const actions = {
  "anvil/command": z.strictObject({ run: commands.optional(), ...z.object(place).partial().shape }),
  "anvil/wait-ci": z.strictObject({ sha: text.optional(), workflow: text.optional(), branch: text.optional() }),
  "anvil/wait-release": z.strictObject({ sha: text.optional(), workflow: text.optional() }),
  "anvil/land": onto,
  "anvil/merge": onto,
  "anvil/deploy": z
    .strictObject({ workflow: text.optional(), environment: text.optional(), sha: text.optional() })
    .refine(({ workflow, environment }) => !workflow || !environment, { error: "takes workflow or environment, and not both" }),
  "anvil/wait-event": event,
  "anvil/mcp": tool,
};
export type Action = keyof typeof actions;
// The ones that need a commit, with what says which one. Without it they take the one of the jobs before them.
const NAMED_BY: Partial<Record<Action, string[]>> = {
  "anvil/wait-ci": ["sha", "branch"],
  "anvil/wait-release": ["sha"],
  "anvil/land": ["commit"],
  "anvil/merge": ["commit"],
  "anvil/deploy": ["sha", "environment"],
};

const job = z
  .strictObject({
    needs: z.array(z.string()).optional(),
    permissions: permissions.optional(),
    on_fail: onFail.optional(),
    // Changes nothing: every job of anvil with write access has the test session. Stored recipes still say it. See docs/e2e.md.
    session: z.literal("test").optional(),
    // A function, or commands for a machine, that make what the check of a gate needs, before each round of it.
    prepare: commands.optional(),
    // If an agent works in it. Without it, describeRecipe finds out.
    kind: z.enum(["agent", "automation"]).optional(),
    uses: z.enum(Object.keys(actions) as Action[]).optional(),
    with: z.union([code, z.record(z.string(), z.unknown())], { error: "must be an object, or a function that returns one" }).optional(),
    // A function, or commands for a machine.
    run: commands.optional(),
    ...z.object(place).partial().shape,
  })
  .superRefine(({ needs, uses, with: given, run, ...rest }, { addIssue }) => {
    const say = (path: PropertyKey[], message: string) => addIssue({ code: "custom", path, message });
    if (rest.prepare !== undefined && !rest.on_fail) say(["prepare"], "goes with on_fail: it makes what the check of a gate needs");
    if (!uses && run === undefined) return say([], "a job needs run, or uses");
    if (!uses && given !== undefined) say(["with"], "goes with uses");
    if (uses && run !== undefined && (uses !== "anvil/command" || run === "function")) say(["run"], `${uses} does the work of this job, so it cannot have run too`);
    if (uses ? uses !== "anvil/command" : run === "function") {
      for (const name of ["runsOn", "setup", "artifacts"] as const) if (rest[name] !== undefined) say([name], "goes with commands in run");
    }
    if (!uses || given === "function") return;
    const values = (given ?? {}) as Record<string, unknown>;
    const read = actions[uses].safeParse(values);
    for (const { path, message } of read.error?.issues ?? []) say(["with", ...path], message);
    if (uses === "anvil/command" && (run === undefined) === (values.run === undefined)) say(["run"], "anvil/command needs its commands once, in run");
    const names = NAMED_BY[uses];
    if (names && !needs?.length && !names.some((name) => values[name] !== undefined)) say(["with"], `${uses} needs ${names.join(" or ")}, because no job comes before this one`);
  });

// What the text between ${{ and }} can start with. See filled in helpers.ts.
const TEMPLATE = /\$\{\{(.*?)\}\}/gs;
const REFERENCE = /^\s*(input|event|needs|round|feedback|findings|history|missing|prepared|previousThreadId|escalate)((?:\.[A-Za-z0-9_-]+)*)\s*$/;

function* textsIn(value: unknown): Generator<string> {
  if (typeof value === "string") yield value;
  else if (typeof value === "object" && value) for (const item of Object.values(value)) yield* textsIn(item);
}

export const definition = z
  .strictObject({
    // For people: a name, one sentence, what a run was asked in their words, and what its steps are called, in the order
    // they come. Steps in one entry run at the same time. A step is named job/name, without the number of its round.
    title: text,
    description: text,
    asked: code.optional(),
    inputs: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/, { error: "the name of an input has only letters, numbers and _" }), input).default({}),
    steps: z.array(z.strictObject({ names: z.record(z.string(), text), sometimes: z.literal(true, { error: "is true, or left out" }).optional() })).default([]),
    on: z.strictObject({ recipe: text, state: z.literal("done").default("done") }).optional(),
    concurrency: z.strictObject({ group: text, limit: z.int().positive() }).optional(),
    jobs: z.record(z.string().regex(NAME, { error: "the name of a job has only a-z, 0-9 and -" }), job),
  })
  .superRefine(({ jobs, steps }, { addIssue }) => {
    const names = Object.keys(jobs);
    const say = (path: (string | number)[], message: string) => addIssue({ code: "custom", path, message });
    if (!names.length) say(["jobs"], "a recipe needs at least one job");
    for (const [name, { needs = [] }] of Object.entries(jobs)) {
      needs.forEach((need, index) => {
        if (!names.includes(need)) say(["jobs", name, "needs", index], `there is no job named ${need}. The jobs are: ${names.join(", ")}`);
      });
    }
    for (const [name, { needs = [], with: given, run, prepare }] of Object.entries(jobs)) {
      for (const [field, value] of Object.entries({ with: given, run, prepare })) {
        for (const [template, inside = ""] of [...textsIn(value)].flatMap((given) => [...given.matchAll(TEMPLATE)])) {
          const [, root, path = ""] = REFERENCE.exec(inside) ?? [];
          const need = path.split(".")[1];
          if (!root) say(["jobs", name, field], `${template} is not understood. It names a value, such as \${{ needs.build.commit }} or \${{ input.branch }}`);
          else if (root === "needs" && !needs.includes(need ?? "")) say(["jobs", name, field], `${template} names a job that is not in needs of ${name}`);
        }
      }
    }
    for (const [name, { on_fail }] of Object.entries(jobs)) {
      if (!on_fail) continue;
      const path = ["jobs", name, "on_fail", "goto"];
      // A set also goes through what is added to it meanwhile.
      const before = new Set(jobs[name]!.needs);
      for (const job of before) for (const need of jobs[job]?.needs ?? []) before.add(need);
      if (!names.includes(on_fail.goto)) say(path, `there is no job named ${on_fail.goto}. The jobs are: ${names.join(", ")}`);
      else if (on_fail.goto === name || !before.has(on_fail.goto)) say(path, `${name} can only go back to a job that comes before it through needs, and ${on_fail.goto} does not`);
    }
    // What can finish, finishes. Jobs that are left wait for each other.
    const done = new Set<string>();
    const ready = () => names.filter((name) => !done.has(name) && (jobs[name]!.needs ?? []).every((need) => done.has(need) || !names.includes(need)));
    for (let next = ready(); next.length; next = ready()) next.forEach((name) => done.add(name));
    const stuck = names.filter((name) => !done.has(name));
    if (stuck.length) say(["jobs"], `these jobs need each other, so none can start: ${stuck.join(", ")}`);
    steps.forEach(({ names: labels }, index) => {
      for (const id of Object.keys(labels)) {
        const [first = "", second = "", ...rest] = id.split("/");
        if (!names.includes(first) || !NAME.test(second) || rest.length) say(["steps", index, "names", id], "a step is named job/name, with the name of one of the jobs");
      }
    });
  });
export type Definition = z.output<typeof definition>;

const artifact = z.object({ id: z.string(), thread_id: z.string(), name: z.string(), type: z.string(), size: z.number(), sha256: z.string() });
export type StoredArtifact = z.output<typeof artifact>;

const thread = z.strictObject({
  prompt: text,
  title: text.optional(),
  access: z.enum(["none", "read", "write"]).optional(),
  // Without them, those of the run.
  agent: z.enum(agents).optional(),
  // A name of Claude, or what OpenCode calls one of its models.
  model: z.union([z.enum(modelNames), z.string().regex(openCodeModel).max(120)]).optional(),
  effort: z.enum(efforts).optional(),
  fast: z.boolean().optional(),
  continue: text.optional(),
});
export type ThreadOptions = z.output<typeof thread>;

const question = z
  .strictObject({
    ask: text,
    choices: z.array(text).min(1),
    // Whoever started the run answers, unless it is for the owner: then no bot can.
    for: z.literal("owner").optional(),
    // The choices that mean nothing without a note.
    note_for: z.array(text).optional(),
    show: z.array(artifact).optional(),
  });
export type WaitOptions = z.output<typeof question> | z.output<typeof event>;
// The first one reads better when it is neither.
const wait = z.unknown().transform((given, context): WaitOptions => {
  const read = (typeof given === "object" && given !== null && "event" in given ? event : question).safeParse(given);
  if (read.success) return read.data;
  for (const { path, message } of read.error.issues) context.addIssue({ code: "custom", path, message });
  return z.NEVER;
});

const branch = text;
const commit = z.string().regex(/^[0-9a-f]{40}$/, { error: "must be the full id of a commit" });
const change = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("create-branch"), branch, commit }),
  z.strictObject({ kind: z.literal("merge-into-branch"), branch, commit }),
  z.strictObject({ kind: z.literal("forward-branch"), branch, commit }),
  z.strictObject({ kind: z.literal("delete-branch"), branch }),
  z.strictObject({ kind: z.literal("open-pull-request"), branch, base: branch, title: text, body: z.string() }),
  z.strictObject({ kind: z.literal("close-pull-request"), number: z.int().positive() }),
  z.strictObject({ kind: z.literal("merge-pull-request"), number: z.int().positive(), commit }),
]);

const outputs = z.record(z.string(), z.unknown());
export type Outputs = z.output<typeof outputs>;

const at = { id: z.int(), job: z.string(), name: z.string() };
// What a script asks anvil while it runs.
export const request = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("thread"), ...at, options: z.unknown().optional() }),
  z.object({ kind: z.literal("machine"), ...at, options: z.unknown().optional() }),
  z.object({ kind: z.literal("wait"), ...at, options: z.unknown().optional() }),
  z.object({ kind: z.literal("tool"), ...at, options: z.unknown().optional() }),
  z.object({ kind: z.literal("step"), ...at }),
  z.object({ kind: z.literal("save"), ...at, outputs: z.unknown().optional() }),
  z.object({ kind: z.literal("github"), ...at, method: z.enum(["read", "defaultBranch", "change"]), argument: z.unknown().optional() }),
]);
export type Request = z.output<typeof request>;

export const verbs = { thread, machine, wait, tool, change, outputs };
