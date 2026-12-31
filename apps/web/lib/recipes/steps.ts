import type { Outputs, StoredArtifact, WaitOptions } from "@anvil/recipes";
import type { ThreadState } from "@/lib/threads/types";
import type { RecipeRecord, RecipeRun } from "./runs";

export type StepState = "pending" | "starting" | "running" | "waiting" | "yours" | "bot" | "done" | "failed" | "canceled";

type PullRequest = { url: string; number: number };
export type Picture = { id: string; name: string };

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
  pictures: Picture[];
  commit: string | null;
  pullRequest: PullRequest | null;
  checks: { name: string; conclusion: string | null; url: string | null }[];
  answer: { choice: string; note: string | null; by: string } | null;
  cost: number | null;
};

// A record with the thread it runs, as the database joins them.
export type JoinedRecord = RecipeRecord & { thread: { state: ThreadState; waiting_for: string | null } | null };

type Named = { steps: { names: Record<string, string>; sometimes?: true }[] };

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

export const picturesOf = (files: StoredArtifact[] = []): Picture[] =>
  files.filter(({ type }) => type.startsWith("image/")).map(({ id, name }) => ({ id, name }));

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

type About = { run: RecipeRun; recipe: (Named & { version: number }) | undefined; records: JoinedRecord[]; by: string; nameOf: (by: string) => string };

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

// The steps of a run in the order they came, with those that ran at the same time in one group, and then the ones that
// are still to come, as far as the recipe can tell.
export function stepsOf({ run, recipe, records, by, nameOf }: About): Step[][] {
  const open = isOpen(run);
  const failedStep = failedStepOf(run, records);
  const groups: { records: JoinedRecord[]; until: number }[] = [];
  for (const record of records) {
    const until = record.settled_at ? Date.parse(record.settled_at) : Infinity;
    const last = groups.at(-1);
    if (last && Date.parse(record.created_at) < last.until) {
      last.records.push(record);
      last.until = Math.min(last.until, until);
    } else groups.push({ records: [record], until });
  }

  // Those that started together were stored in any order.
  const byName = (a: JoinedRecord, b: JoinedRecord) => a.name.localeCompare(b.name, "en", { numeric: true });
  const steps = groups.map((group) =>
    group.records.toSorted(byName).map((record): Step => {
      const id = `${record.job}/${record.name}`;
      const outputs = record.result?.outputs ?? {};
      const state = stateOf(record, open, id === failedStep, by);
      const asks = "ask" in record.options;
      return {
        id,
        label: titleOf(recipe, id, group.records.length),
        state,
        // A step of code is stored when it ends, so how long it took is not known.
        startedAt: record.kind === "step" && !record.thread_id ? null : record.created_at,
        endedAt: record.settled_at ?? (open ? null : run.updated_at),
        threadId: record.thread_id,
        planOf: open && record.thread?.waiting_for === "approval" ? record.thread_id : null,
        waitsFor: asks && open && record.state === "pending" ? answererOf(record.options, by) : null,
        pictures: picturesOf(record.result?.artifacts),
        commit: asks ? null : commitOf(outputs),
        pullRequest: pullRequestOf(outputs),
        checks: Array.isArray(outputs.checks) ? (outputs.checks as Step["checks"]) : [],
        answer:
          asks && record.result
            ? { choice: String(outputs.choice), note: text(outputs.note), by: nameOf(record.result.answered_by ?? "") }
            : null,
        cost: null,
      };
    }),
  );

  // Code that fails is not stored as a step.
  if (failedStep && !steps.flat().some(({ id }) => id === failedStep)) {
    steps.push([{ ...planned(failedStep, labelOf(recipe, failedStep).label, "failed") }]);
  }
  if (!open || !recipe || recipe.version !== run.version) return steps;

  const reached = groups.length ? Math.max(...groups.at(-1)!.records.map(({ job, name }) => labelOf(recipe, `${job}/${name}`).place)) : -1;
  const working = run.state === "running" && !records.some(({ state }) => state === "pending");
  const next = recipe.steps.slice(reached + 1).filter(({ sometimes }) => !sometimes);
  return [
    ...steps,
    ...next.map(({ names }, index) => Object.entries(names).map(([id, label]) => planned(id, label, working && index === 0 ? "running" : "pending"))),
  ];
}
