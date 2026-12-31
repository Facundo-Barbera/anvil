import { computeTypes, efforts, modelNames } from "@anvil/protocol";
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
// another way, because this one found the same as an earlier one.
export type GateResult = {
  round: number;
  goto: string;
  passed: boolean;
  feedback: string | null;
  summary: string | null;
  findings: string[];
  stalled: boolean;
  escalated: boolean;
};

const job = z.strictObject({ needs: z.array(z.string()).optional(), permissions: permissions.optional(), on_fail: onFail.optional(), run: code });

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
  model: z.enum(modelNames).optional(),
  effort: z.enum(efforts).optional(),
  fast: z.boolean().optional(),
  continue: text.optional(),
});
export type ThreadOptions = z.output<typeof thread>;

// Commands on a machine of their own, without an agent.
const machine = z.strictObject({
  runsOn: z.enum(Object.keys(computeTypes) as (keyof typeof computeTypes)[]),
  setup: z.array(z.enum(["docker"])).default([]),
  commands: z.array(text).min(1),
  artifacts: z.array(text).default([]),
});
export type MachineCode = z.output<typeof machine>;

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
const event = z.strictObject({ event: z.enum(Object.keys(events)), match: z.record(z.string(), z.string()) });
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
  z.object({ kind: z.literal("step"), ...at }),
  z.object({ kind: z.literal("save"), ...at, outputs: z.unknown().optional() }),
  z.object({ kind: z.literal("github"), ...at, method: z.enum(["read", "defaultBranch", "change"]), argument: z.unknown().optional() }),
]);
export type Request = z.output<typeof request>;

export const verbs = { thread, machine, wait, change, outputs };
