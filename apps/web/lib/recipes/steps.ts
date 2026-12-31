import type { Outputs, StoredArtifact, WaitOptions } from "@anvil/recipes";
import type { ViewerFile } from "@anvil/ui/viewer";
import type { ThreadState } from "@/lib/threads/types";
import type { RecipeRecord, RecipeRun } from "./runs";

export type StepState = "pending" | "starting" | "running" | "waiting" | "yours" | "bot" | "done" | "failed" | "canceled" | "skipped";

type PullRequest = { url: string; number: number };

export type Step = {
  id: string;
  label: string;
  state: StepState;
  startedAt: string | null;
  endedAt: string | null;
  threadId: string | null;
  // Set when the thread waits for a decision about its plan.
  planOf: string | null;
  // Who has to answer what it asks: you, or the name of a bot.
  waitsFor: string | null;
  pictures: ViewerFile[];
  commit: string | null;
  pullRequest: PullRequest | null;
  checks: { name: string; conclusion: string | null; url: string | null }[];
  answer: { choice: string; note: string | null; by: string } | null;
  cost: number | null;
};

// The second step comes after the first one.
export type Line = { from: string; to: string };

// A record with the thread it runs, as the database joins them.
export type JoinedRecord = RecipeRecord & { thread: { state: ThreadState; waiting_for: string | null } | null };

type Named = { steps: { names: Record<string, string>; sometimes?: true }[] };
// What a recipe declares about its order.
type Shape = Named & { version: number; jobs: Record<string, { needs?: string[] }> };

const OPEN = ["queued", "running", "waiting"];
export const isOpen = ({ state }: { state: ThreadState }) => OPEN.includes(state);

// by is who started the run.
export const answererOf = (options: WaitOptions, by: string) => ("ask" in options && options.for === "owner" ? "you" : by);
export const forYou = ({ waitsFor }: { waitsFor: string | null }) => waitsFor === "you";

const text = (value: unknown) => (typeof value === "string" && value ? value : null);
const part = (value: unknown) => (typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {});

export function pullRequestOf(outputs: Outputs = {}): PullRequest | null {
  const urls = [outputs.url, part(outputs.staging).url, part(outputs.delivery).pull_request_url];
  for (const url of urls) {
    const number = /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/(\d+)$/.exec(text(url) ?? "")?.[1];
    if (number) return { url: String(url), number: Number(number) };
  }
  return null;
}

export const commitOf = (outputs: Outputs = {}) => text(part(outputs.delivery).commit) ?? text(outputs.commit);

type ToView = (file: StoredArtifact) => ViewerFile;

export const picturesOf = (files: StoredArtifact[] = [], toView?: ToView) =>
  toView ? files.filter(({ type }) => type.startsWith("image/")).map(toView) : [];

const ROUND = /-(\d+)$/;

function labelOf(recipe: Named | undefined, id: string) {
  const plain = id.replace(ROUND, "");
  const place = recipe?.steps.findIndex(({ names }) => id in names || plain in names) ?? -1;
  const names = recipe?.steps[place]?.names;
  const name = id.split("/")[1] ?? id;
  const label = names?.[id] ?? names?.[plain] ?? `${name[0]?.toUpperCase()}${name.slice(1).replaceAll("-", " ")}`;
  return { label, place, round: names && !(id in names) ? Number(ROUND.exec(id)?.[1]) : null };
}

// The same step in a later round, or next to others like it, has its number.
export function titleOf(recipe: Named | undefined, id: string, among: number) {
  const { label, round } = labelOf(recipe, id);
  return round && (round > 1 || among > 1) ? `${label} ${round}` : label;
}

// Where a run failed. Runs from before anvil stored it name only the thread, in their failure.
export function failedStepOf(run: Pick<RecipeRun, "failure" | "failed_step">, records: RecipeRecord[]) {
  if (!run.failure) return null;
  const named = records.filter(({ thread_id }) => thread_id && run.failure!.includes(thread_id));
  const failed = records.find(({ state, error }) => state === "failed" && error === run.failure);
  const found = failed ?? named.at(-1);
  return found ? `${found.job}/${found.name}` : run.failed_step;
}

const commit = /\b([0-9a-f]{12})[0-9a-f]{28}\b/g;

// What the engine wrote, without the ids that say nothing to a person. The step and its thread are next to it.
export const plainFailure = (failure: string) =>
  failure
    .replace(/^Thread thr_\w+ pushed nothing: it made no commit$/, "Its thread ended without a commit, so there was nothing to go on with.")
    .replace(/^Thread thr_\w+ pushed nothing: /, "Its work could not be pushed: ")
    .replace(/^Thread thr_\w+ was canceled$/, "Its thread was canceled.")
    .replace(/^Thread thr_\w+ failed: /, "Its thread stopped with an error: ")
    .replace(/^The (.+) in thr_\w+ did not pass/gm, "The $1 did not pass")
    .replace(/ \(thr_\w+\)/g, "")
    .replace(commit, "$1");

// `by` is who started the run. Without a run it is what the recipe is going to do.
type About = { recipe: Shape | undefined; run?: RecipeRun; records?: JoinedRecord[]; by?: string; nameOf?: (by: string) => string; toView?: ToView };

function stateOf(record: JoinedRecord, open: boolean, failed: boolean, by: string): StepState {
  if (failed || record.state === "failed") return failed ? "failed" : open ? "failed" : "canceled";
  if (record.state === "done") return "done";
  if (!open) return "canceled";
  if (record.kind === "wait") return !("ask" in record.options) ? "waiting" : answererOf(record.options, by) === "you" ? "yours" : "bot";
  if (record.thread?.waiting_for === "approval") return "yours";
  return record.thread?.state === "queued" ? "starting" : "running";
}

const planned = (id: string, label: string, state: StepState): Step => ({
  id, label, state,
  startedAt: null, endedAt: null, threadId: null, planOf: null, waitsFor: null, pictures: [], commit: null, pullRequest: null, checks: [], answer: null, cost: null,
});

// Records that ran at the same time, or that the recipe names together, are one group. The others came one after the other.
function together(records: JoinedRecord[], recipe: Named | undefined) {
  const groups: { records: JoinedRecord[]; until: number }[] = [];
  const placeOf = ({ job, name }: JoinedRecord) => recipe?.steps.findIndex(({ names }) => `${job}/${name}` in names) ?? -1;
  for (const record of records) {
    const until = record.settled_at ? Date.parse(record.settled_at) : Infinity;
    const last = groups.at(-1);
    const named = placeOf(record);
    if (last && (Date.parse(record.created_at) < last.until || (named >= 0 && last.records.some((other) => placeOf(other) === named)))) {
      last.records.push(record);
      last.until = Math.min(last.until, until);
    } else groups.push({ records: [record], until });
  }
  // Those that started together were stored in any order.
  return groups.map((group) => group.records.toSorted((a, b) => a.name.localeCompare(b.name, "en", { numeric: true })));
}

// A line that others say already, by way of steps in between, is left out.
function direct(lines: Line[]) {
  const nextOf = Map.groupBy(lines, ({ from }) => from);
  const reached = new Map<string, Set<string>>();
  const allAfter = (id: string): Set<string> => {
    const known = reached.get(id);
    if (known) return known;
    const found = new Set((nextOf.get(id) ?? []).flatMap(({ to }) => [to, ...allAfter(to)]));
    reached.set(id, found);
    return found;
  };
  return lines.filter(({ from, to }) => !nextOf.get(from)!.some((other) => other.to !== to && allAfter(other.to).has(to)));
}

// The graph of a run: every step, and a line to each one from what it comes after. Inside a job, a group of steps comes
// after the group before it. The first group of a job comes after the last one of every job it needs. What happened has
// its place by job and time, and what the recipe declares and did not happen yet follows it.
export function graphOf({ recipe, run, records = [], by = "you", nameOf = String, toView }: About): { steps: Step[]; lines: Line[] } {
  const open = !run || isOpen(run);
  // A recipe that changed since says nothing about the order of an old run, so that one is a single row in time.
  const shape = recipe && (!run || recipe.version === run.version) ? recipe : null;
  const failedStep = run ? failedStepOf(run, records) : null;
  // Between two steps the next one is code that runs, except after a wait: what came out of it decides what is next.
  const between = run?.state === "running" && !records.some(({ state }) => state === "pending") && records.at(-1)?.kind !== "wait";

  const happened = (record: JoinedRecord, among: number): Step => {
    const id = `${record.job}/${record.name}`;
    const outputs = record.result?.outputs ?? {};
    const asks = "ask" in record.options;
    return {
      id,
      label: titleOf(recipe, id, among),
      state: stateOf(record, open, id === failedStep, by),
      // A step of code is stored when it ends, so how long it took is not known.
      startedAt: record.kind === "step" && !record.thread_id ? null : record.created_at,
      endedAt: record.settled_at ?? (open ? null : (run?.updated_at ?? null)),
      threadId: record.thread_id,
      planOf: open && record.thread?.waiting_for === "approval" ? record.thread_id : null,
      waitsFor: asks && open && record.state === "pending" ? answererOf(record.options, by) : null,
      pictures: picturesOf(record.result?.artifacts, toView),
      commit: asks ? null : commitOf(outputs),
      pullRequest: pullRequestOf(outputs),
      checks: Array.isArray(outputs.checks) ? (outputs.checks as Step["checks"]) : [],
      answer:
        asks && record.result
          ? { choice: String(outputs.choice), note: text(outputs.note), by: nameOf(record.result.answered_by ?? "") }
          : null,
      cost: null,
    };
  };

  const chains = new Map<string, Step[][]>();
  function chainOf(job: string): Step[][] {
    const known = chains.get(job);
    if (known) return known;
    const mine = shape ? records.filter((record) => record.job === job) : records;
    const groups = together(mine, recipe).map((group) => group.map((record) => happened(record, group.length)));
    // Code that fails is not stored as a step.
    if (failedStep && (!shape || failedStep.startsWith(`${job}/`)) && !groups.flat().some(({ id }) => id === failedStep)) {
      groups.push([planned(failedStep, labelOf(recipe, failedStep).label, "failed")]);
    }
    chains.set(job, groups);
    if (!shape) return groups;

    // The last group that the recipe declares says how far the job is. A step of its own in between says nothing.
    const placeOf = (group: Step[]) => Math.max(...group.map(({ id }) => labelOf(shape, id).place));
    const last = groups.findLast((group) => placeOf(group) >= 0) ?? [];
    const reached = last.length ? placeOf(last) : -1;
    const ready = between && (shape.jobs[job]?.needs ?? []).every((need) => chainOf(need).flat().every(({ state }) => state === "done"));
    const came = new Set(last.flatMap(({ id }) => [id, id.replace(ROUND, "")]));
    // A step that a run may not need is not promised.
    const rest = shape.steps.flatMap(({ names, sometimes }, place) => {
      const own = Object.entries(names).filter(([id]) => id.startsWith(`${job}/`) && !came.has(id));
      return sometimes || place < reached || (place === reached && last !== groups.at(-1)) || !own.length ? [] : [{ place, own }];
    });
    const working = rest.find(({ place }) => place > reached);
    for (const { place, own } of rest) {
      const steps = own.map(([id, label]) => planned(id, label, !open ? "skipped" : ready && place === working?.place ? "running" : "pending"));
      if (place === reached) last.push(...steps);
      else groups.push(steps);
    }
    return groups;
  }

  // A job without a step to show passes on what it waits for.
  const endsOf = (job: string): Step[] => chainOf(job).at(-1) ?? startsAfter(job);
  const startsAfter = (job: string): Step[] => [...new Set((shape?.jobs[job]?.needs ?? []).flatMap(endsOf))];
  const jobs = shape ? Object.keys(shape.jobs) : [""];
  const lines = jobs.flatMap((job) =>
    chainOf(job).flatMap((group, index, groups) => {
      const before = index ? groups[index - 1]! : startsAfter(job);
      return group.flatMap(({ id: to }) => before.map(({ id: from }) => ({ from, to })));
    }),
  );
  return { steps: jobs.flatMap((job) => chainOf(job).flat()), lines: direct(lines) };
}
