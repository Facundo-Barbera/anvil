import { modelName, readChoice, type StoredChoice } from "@anvil/protocol";
import type { Action, Definition, GateResult, Outputs, StoredArtifact, WaitOptions } from "@anvil/recipes";
import type { Line } from "@anvil/ui/graph";
import type { ViewerFile } from "@anvil/ui/viewer";
import { choiceOf } from "../threads/choice";
import type { ThreadState } from "../threads/types";
import type { Spent } from "./costs";
import type { RecipeRecord, RecipeRun } from "./runs";

export type StepState = "pending" | "starting" | "running" | "waiting" | "stuck" | "yours" | "bot" | "done" | "failed" | "canceled" | "skipped";

type PullRequest = { url: string; number: number };

// What a gate said at the end of its round. One that could not check something found nothing to fix.
type Verdict = Pick<GateResult, "feedback" | "summary" | "stalled" | "escalated" | "passed"> & { unverified: boolean };

// Who does a step: a thread with a model, code, a machine or a wait for GitHub, or a person who is asked.
type StepKind = NonNullable<Definition["jobs"][string]["kind"]> | "decision";

export type Step = {
  id: string;
  // The name that the recipe has for it, which all of its rounds share, and which of them this is.
  base: string;
  round: number;
  label: string;
  // Null while only the script knows, before it starts.
  kind: StepKind | null;
  // The name of the model of a thread, null when it is not known.
  model: string | null;
  // What came out of it, in one line. Of a step that is stuck, why.
  summary: string | null;
  state: StepState;
  startedAt: string | null;
  endedAt: string | null;
  threadId: string | null;
  // Set when the thread waits for a decision about its plan.
  planOf: string | null;
  // Who has to answer what it asks: you, or the name of a bot.
  waitsFor: string | null;
  // The open question it asks, by the name of the record.
  wait: string | null;
  pictures: ViewerFile[];
  commit: string | null;
  pullRequest: PullRequest | null;
  checks: { name: string; conclusion: string | null; url: string | null }[];
  answer: { choice: string; note: string | null; by: string } | null;
  cost: Spent | null;
  // Only for the step that a gate judged, in the round it did.
  verdict?: Verdict;
  // What an earlier round said, for the step that it sent the work back to.
  sentBack?: string;
  // Before anything ran: a gate can send the work back, and then this step runs again.
  repeats?: boolean;
};

// A record with the thread it runs, as the database joins them.
export type JoinedRecord = RecipeRecord & { thread: (StoredChoice & { state: ThreadState; waiting_for: string | null; stalled_since: string | null }) | null };

type Named = Pick<Definition, "steps"> & Partial<Pick<Definition, "jobs">>;
// What a recipe declares about its order.
type Shape = Named & Pick<Definition, "jobs"> & Partial<Pick<Definition, "inputs">> & { version: number };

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

export const isBad = ({ conclusion }: Pick<Step["checks"][number], "conclusion">) => conclusion !== null && !["success", "neutral", "skipped"].includes(conclusion);

export function checksInWords(checks: Step["checks"]) {
  const bad = checks.filter(isBad).length;
  return bad ? `${bad} of ${checks.length} checks failed` : `${checks.length} ${checks.length === 1 ? "check" : "checks"} passed or skipped`;
}

type ToView = (file: StoredArtifact) => ViewerFile;

export const picturesOf = (files: StoredArtifact[] = [], toView?: ToView) =>
  toView ? files.filter(({ type }) => type.startsWith("image/")).map(toView) : [];

const ROUND = /-(\d+)$/;
// What the server adds to the name of a step that lands work, for each conflict it solves. See land.ts of packages/recipes.
const RESOLVES = /-resolve-\d+$/;
const idOf = ({ job, name }: RecipeRecord) => `${job}/${name}`;

// The engine keeps what a review decided in a step of its own, which is not one to show.
const GATE = /^_gate(-\d+)?$/;
const isGate = ({ name }: RecipeRecord) => GATE.test(name);
// What it asks when a round found the same as an earlier one, or could not check something. Older helpers called that
// access. See judge in helpers.ts of packages/recipes.
const ASKED = /^(?:stall|missing|access)-round(?:-\d+)?$/;

const firstLine = (value: string | null) => value?.split("\n").find((line) => line.trim())?.trim() ?? null;

// A check as the summary of an event about checks has it, one in each line. See events.ts of packages/recipes.
const CHECK = /^(.+): (success|neutral|skipped|failure|error|inactive|cancelled|timed_out|action_required|startup_failure|stale|null)(?: \((.+)\))?(?: https?:\/\/\S+)?$/;

// A summary for a place with little room, without addresses. The details of the step have all of it.
function inShort(summary: string | null) {
  const lines = (summary ?? "").split("\n").flatMap((line) => line.trim() || []);
  const checks = lines.flatMap((line) => {
    const [, name, conclusion = null, why] = CHECK.exec(line) ?? [];
    return name ? [{ conclusion, words: why ? `${name} (${why})` : name }] : [];
  });
  if (lines.length && checks.length === lines.length) {
    const [first, ...more] = checks.filter(isBad);
    return first ? `CI failed: ${first.words}${more.length ? ` and ${more.length} more` : ""}` : "CI passed";
  }
  const words = lines.join(" ").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[(<]?https?:\/\/[^\s)>]+[)>]?/g, "");
  return words.replace(/\s+/g, " ").trim() || null;
}

// A round that older helpers stored says what it could not check in missing_access.
type StoredGate = Pick<GateResult, "round" | "passed" | "findings" | "stalled" | "escalated"> & { missing_access?: string[] };

// What each gate said, by its job and round, and the same in a few words as short.
function verdictsOf(records: RecipeRecord[], job: string) {
  return new Map(
    records.flatMap((record): [number, { at: number; short: string | null; verdict: Verdict }][] => {
      if (record.job !== job || !isGate(record) || !record.result) return [];
      const { round, passed, findings, stalled, escalated, missing_access: lacked, missing = lacked ?? [], ...said } = record.result.outputs._loop as Partial<GateResult> & StoredGate;
      const feedback = said.feedback ?? text([...findings, ...missing].map((finding) => `- ${finding}`).join("\n"));
      const summary = said.summary ?? firstLine(feedback);
      const verdict = { feedback, summary, passed, stalled, escalated, unverified: missing.length > 0 };
      return [[round, { at: Date.parse(record.created_at), short: inShort(summary), verdict }]];
    }),
  );
}

// Each gate that can send the work back, with the job it goes back to and every job that then runs again.
function loopsOf(jobs: Definition["jobs"] = {}) {
  const comesAfter = (job: string, first: string): boolean => job === first || (jobs[job]?.needs ?? []).some((need) => comesAfter(need, first));
  return Object.entries(jobs).flatMap(([review, { on_fail }]) => {
    if (!on_fail || !jobs[on_fail.goto]) return [];
    const { goto } = on_fail;
    return [{ review, goto, jobs: Object.keys(jobs).filter((job) => comesAfter(job, goto) && comesAfter(review, job)) }];
  });
}

// The name of the only record that a job without code of its own makes. See automate in helpers.ts of packages/recipes.
const RECORDED: Record<Action, string> = {
  "anvil/command": "run",
  "anvil/wait-ci": "ci",
  "anvil/wait-release": "release",
  "anvil/deploy": "deploy",
  "anvil/wait-event": "event",
  "anvil/land": "land",
  "anvil/merge": "merge",
  "anvil/mcp": "mcp",
};

// The recipe with the steps of those jobs named like their records, whatever it calls them. One step for each record: the
// one that has its name already, or else the first.
export function asRecorded<T extends Pick<Definition, "jobs" | "steps">>(recipe: T): T {
  const recordOf = (id: string) => {
    const [job = "", name = ""] = id.split("/");
    const { uses, run } = recipe.jobs[job] ?? {};
    const action = uses ?? (run !== undefined && run !== "function" ? "anvil/command" : null);
    if (!action || name.replace(ROUND, "") === RECORDED[action] || ASKED.test(name)) return id;
    return `${job}/${RECORDED[action]}`;
  };
  const taken = new Set(recipe.steps.flatMap(({ names }) => Object.keys(names)));
  const steps = recipe.steps.map((step) => ({
    ...step,
    names: Object.fromEntries(
      Object.entries(step.names).flatMap(([id, label]) => {
        const record = recordOf(id);
        if (record !== id && taken.has(record)) return [];
        taken.add(record);
        return [[record, label]];
      }),
    ),
  }));
  return { ...recipe, steps };
}

function labelOf(recipe: Named | undefined, id: string) {
  const plain = id.replace(ROUND, "");
  const place = recipe?.steps.findIndex(({ names }) => id in names || plain in names) ?? -1;
  const names = recipe?.steps[place]?.names;
  const name = id.split("/")[1] ?? id;
  const label = names?.[id] ?? names?.[plain] ?? (ASKED.test(name) ? "Decide how to go on" : `${name[0]?.toUpperCase()}${name.slice(1).replaceAll("-", " ")}`);
  return { label, place, round: names && !(id in names) ? Number(ROUND.exec(id)?.[1]) : null };
}

const inRound = (label: string, round: number) => (round > 1 ? `${label} · round ${round}` : label);

// The same step in a later round of a loop says so, and one next to others like it has its number.
export function titleOf(recipe: Named | undefined, id: string, among: number) {
  const { label, round } = labelOf(recipe, id);
  if (round && among === 1 && loopsOf(recipe?.jobs).some(({ jobs }) => jobs.includes(id.split("/")[0]!))) return inRound(label, round);
  return round && (round > 1 || among > 1) ? `${label} ${round}` : label;
}

// Where a run failed. Runs from before anvil stored it name only the thread, in their failure.
export function failedStepOf(run: Pick<RecipeRun, "failure" | "failed_step">, records: RecipeRecord[]) {
  if (!run.failure) return null;
  const named = records.filter(({ thread_id }) => thread_id && run.failure!.includes(thread_id));
  const failed = records.find(({ state, error }) => state === "failed" && error === run.failure);
  const found = failed ?? named.at(-1);
  const id = found ? idOf(found) : run.failed_step;
  const [job, name = ""] = id?.split("/") ?? [];
  if (!GATE.test(name)) return id;
  // A gate that fails is shown at the review it belongs to.
  const review = records.findLast((record) => record.job === job && !isGate(record));
  return review ? idOf(review) : null;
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
  if (record.kind === "wait") return !("ask" in record.options) ? (record.stuck ? "stuck" : "waiting") : answererOf(record.options, by) === "you" ? "yours" : "bot";
  if (record.thread?.waiting_for === "approval") return "yours";
  return record.thread?.state === "queued" ? "starting" : "running";
}

// The first line that says something, without the marks of Markdown. A heading only counts when there is nothing else.
function plainLine(value: string | null) {
  const lines = (value ?? "").split("\n").filter((line) => /[\p{L}\p{N}]/u.test(line));
  const line = lines.find((line) => !/^\s*(#|```)/.test(line)) ?? lines[0];
  return line?.replace(/^\s*(#+|>|[-*+]|\d+\.)\s+/, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\*\*|__|`/g, "").trim() || null;
}

const LANDED: Record<string, string> = { landed: "Landed", moved: "The branch moved before it could land", rejected: "Rejected", split: "Did not pass together, so it is tried in parts" };

// What a record came to, in one line. What it says itself wins over what can be told from its outputs.
function summaryOf({ result, error, options }: JoinedRecord, checks: Step["checks"], answer: Step["answer"]) {
  if (error) return plainLine(plainFailure(error));
  if (!result) return null;
  if (answer) return `“${answer.choice}”${answer.note ? `: ${plainLine(answer.note)}` : `, by ${answer.by}`}`;
  if (checks.length) return checksInWords(checks);
  const { outputs, response } = result;
  const said = plainLine(text(response) ?? text(outputs.summary) ?? (outputs.passed === false ? text(outputs.feedback) : null));
  if (said) return said;
  if ("event" in options) return text(outputs.conclusion);
  const [commit, branch] = [commitOf(outputs)?.slice(0, 7), text(part(outputs.delivery).branch) ?? text(outputs.branch)];
  const landed = LANDED[String(outputs.result)] ?? (outputs.merged === true ? "Merged" : null);
  if (landed) return commit ? `${landed}: ${commit}` : landed;
  const pullRequest = pullRequestOf(outputs);
  if (pullRequest) return `Pull request #${pullRequest.number}`;
  if (Array.isArray(outputs.deleted)) return `${outputs.deleted.length} ${outputs.deleted.length === 1 ? "branch" : "branches"} deleted`;
  return branch && commit ? `${branch} at ${commit}` : commit ? `Commit ${commit}` : branch;
}

const planned = (id: string, base: string, round: number, label: string, state: StepState): Step => ({
  id, base, round, state,
  label: inRound(label, round),
  kind: null, model: null, summary: null,
  startedAt: null, endedAt: null, threadId: null, planOf: null, waitsFor: null, wait: null, pictures: [], commit: null, pullRequest: null, checks: [], answer: null, cost: null,
});

// Records that ran at the same time, or that the recipe names together, are one group. The others came one after the other.
function together(records: JoinedRecord[], placeOf: (record: JoinedRecord) => number) {
  const groups: { records: JoinedRecord[]; until: number }[] = [];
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

// The graph of a run as it happened: every step, and a line to each one from what it comes after. Inside a job, a group of
// steps comes after the group before it. The first group of a job comes after the last one of every job it needs. Each
// round of a loop has steps of its own, after all of the round before it, so no line goes back. What the recipe declares
// and did not happen yet follows at the end, in the round it is going to be. Without a run it is what the recipe declares.
export function graphOf({ recipe: declares, run, records: stored = [], by = "you", nameOf = String, toView }: About): { steps: Step[]; lines: Line[] } {
  const open = !run || isOpen(run);
  const recipe = declares && asRecorded(declares);
  // A recipe that changed since says nothing about the order of an old run, so that one is a single row in time.
  const shape = recipe && (!run || recipe.version === run.version) ? recipe : null;
  const records = stored.filter((record) => !isGate(record));
  const failedStep = run ? failedStepOf(run, stored) : null;
  // Between two steps the next one is code that runs, except after a wait: what came out of it decides what is next.
  const between = run?.state === "running" && !records.some(({ state }) => state === "pending") && records.at(-1)?.kind !== "wait";

  const jobs = shape ? Object.keys(shape.jobs) : [""];
  const jobOf = (id: string) => (shape ? id.split("/")[0]! : "");
  const needsOf = (job: string) => shape?.jobs[job]?.needs ?? [];
  const loops = loopsOf(shape?.jobs).map((loop) => ({ ...loop, verdicts: verdictsOf(stored, loop.review) }));
  const loopOf = (review: string) => loops.find((loop) => loop.review === review);

  // Loops that share a job go round together, as the engine has it.
  const circles: Set<string>[] = [];
  for (const loop of loops) {
    const shared = circles.filter((circle) => loop.jobs.some((job) => circle.has(job)));
    for (const circle of shared) circles.splice(circles.indexOf(circle), 1);
    circles.push(new Set([...loop.jobs, ...shared.flatMap((circle) => [...circle])]));
  }
  const circleOf = (job: string) => circles.find((circle) => circle.has(job));
  const gatesOf = (job: string) => loops.filter(({ review }) => circleOf(job)?.has(review));

  // The engine puts the number of a later round at the end of every name, and a script can number its own names too. A
  // round starts when every gate of the one before it has decided, so a name from before that has a number of its own.
  const roundOf = (id: string, since = Infinity) => {
    const round = Number(ROUND.exec(id.replace(RESOLVES, ""))?.[1] ?? 1);
    const decided = gatesOf(jobOf(id)).flatMap(({ verdicts }) => verdicts.get(round - 1)?.at ?? []);
    return decided.length && since >= Math.max(...decided) ? round : 1;
  };
  // The name that the recipe has for it, without the round.
  const baseOf = (id: string, round: number) => (round > 1 ? id.replace(new RegExp(`-${round}(?=$|-resolve-\\d+$)`), "") : id);

  const key = (job: string, round: number) => `${job} ${round}`;
  const ran = Map.groupBy(records, (record) => key(shape ? record.job : "", roundOf(idOf(record), Date.parse(record.created_at))));
  const failedAt = failedStep && key(jobOf(failedStep), roundOf(failedStep));
  const hasRun = (job: string, round: number) => ran.has(key(job, round)) || failedAt === key(job, round);

  // The gates that did not let a round go on, where each one sends the work, and why. One is open when it passed, or when
  // whoever was asked accepted the work. One that could not check something runs again itself, unless the answer was to
  // send the work back. See judge in helpers.ts of packages/recipes.
  const closedIn = (job: string, round: number) =>
    gatesOf(job).flatMap(({ review, goto, verdicts }) => {
      const verdict = verdicts.get(round)?.verdict;
      const { choice, note } = ran.get(key(review, round))?.find(({ name }) => ASKED.test(name))?.result?.outputs ?? {};
      if (!verdict || verdict.passed || choice === "accept-anyway") return [];
      const isSent = !verdict.unverified || choice === "send-back";
      const why = [choice === "send-back" ? null : verdict.feedback, text(note)].filter(Boolean).join("\n\n");
      return [{ review, goto: isSent ? goto : review, why }];
    });
  // The last round that something ran in, and the one that is going to be the last, which has started or is next.
  const reachedBy = (job: string) => {
    const members = [...(circleOf(job) ?? [])];
    let round = 1;
    while (members.some((member) => hasRun(member, round + 1))) round += 1;
    return round;
  };
  const lastOf = (job: string) => reachedBy(job) + (open && closedIn(job, reachedBy(job)).length ? 1 : 0);

  const isAfter = (job: string, first: string): boolean => job === first || needsOf(job).some((need) => isAfter(need, first));
  // If a job has a place in a round: it ran in it or is still going to. What an open gate let through is kept, and runs
  // again only when it comes after the job that the work went back to.
  const isIn = (job: string, round: number): boolean => {
    if (hasRun(job, round)) return true;
    const [reached, last] = [reachedBy(job), lastOf(job)];
    if (round < reached) return false;
    const earlier = Array.from({ length: round - 1 }, (_, index) => index + 1);
    const isDue = !earlier.some((other) => hasRun(job, other)) || closedIn(job, round - 1).some(({ goto }) => isAfter(job, goto));
    // Next to a gate that closed, the rest of its round still goes on.
    return isDue && (round === last || !closedIn(job, round).some(({ review }) => isAfter(job, review)));
  };
  // A job ended when something that needs it ran, when its gate decided, or when a later round began.
  const hasEnded = (job: string, round: number) =>
    loopOf(job)?.verdicts.has(round) ||
    reachedBy(job) > round ||
    jobs.some((other) => needsOf(other).includes(job) && (circleOf(other) && circleOf(other) === circleOf(job) ? hasRun(other, round) : records.some((record) => record.job === other)));

  // A flow made from a plan names every step that has a thread in its input `models`. Others can have one input `model` for
  // all of them. A step for which neither names one is going to have the model of the run. Once there is a thread, its own model
  // is the one that counts. A job without an agent has no thread, and in
  // one with an agent any step can be code.
  const inputs = run?.inputs ?? Object.fromEntries(Object.entries(recipe?.inputs ?? {}).map(([name, input]) => [name, input.default]));
  const named = typeof inputs.models === "object" && inputs.models !== null ? part(inputs.models) : null;
  const chosenFor = (own: Record<string, unknown>) => {
    const named = { agent: text(own.agent), model: text(own.model) ?? text(inputs.model) };
    return readChoice(named) ?? (run ? readChoice(run) : null);
  };
  const madeBy = (id: string, record?: JoinedRecord): Pick<Step, "kind" | "model"> => {
    const own = named && (named[id] ?? named[id.replace(ROUND, "")]);
    const before = (): Step["kind"] => {
      if (own) return "agent";
      if (inputs.plan && id.endsWith("/decide")) return "decision";
      return named || shape?.jobs[id.split("/")[0]!]?.kind === "automation" ? "automation" : null;
    };
    const after = ({ kind, options }: JoinedRecord) => (kind === "thread" ? "agent" : "ask" in options ? "decision" : "automation");
    const kind = record ? after(record) : before();
    const choice = record?.thread ? choiceOf(record.thread) : chosenFor(part(own));
    return { kind, model: kind === "agent" && choice ? modelName(choice) : null };
  };

  const taken = new Set(records.map(idOf));
  const isNamed = (id: string) => recipe?.steps.some(({ names }) => id in names) ?? false;
  // What a record came to, in the round it ran.
  const happened = (record: JoinedRecord, round: number, among: number): Step => {
    const id = idOf(record);
    const base = baseOf(id, round);
    const outputs = record.result?.outputs ?? {};
    const asks = "ask" in record.options;
    const checks = Array.isArray(outputs.checks) ? (outputs.checks as Step["checks"]).map(({ name, conclusion, url }) => ({ name, conclusion, url })) : [];
    const answer =
      asks && record.result
        ? { choice: String(outputs.choice), note: text(outputs.note), by: nameOf(record.result.answered_by ?? "") }
        : null;
    // A step that failed and that its gate sent back did not end the run.
    const judged = record.state === "failed" && id !== failedStep && loopOf(record.job)?.verdicts.has(round);
    const state = judged ? "done" : stateOf(record, open, id === failedStep, by);
    // A script can try a step again without a loop. The first time has no number, and one of several at once is no retry.
    const attempt = Number(ROUND.exec(base)?.[1]);
    const isRetry = among === 1 && attempt > 1 && !isNamed(base) && taken.has(base.replace(ROUND, ""));
    return {
      id,
      base,
      round,
      ...madeBy(base, record),
      summary: state === "stuck" ? record.stuck : summaryOf(record, checks, answer),
      label: inRound(isRetry ? inRound(labelOf(recipe, base).label, attempt) : titleOf(recipe, base, among), round),
      state,
      // A step of code is stored when it ends, so how long it took is not known.
      startedAt: record.kind === "step" && !record.thread_id ? null : record.created_at,
      endedAt: record.settled_at ?? (open ? null : (run?.updated_at ?? null)),
      threadId: record.thread_id,
      planOf: open && record.thread?.waiting_for === "approval" ? record.thread_id : null,
      waitsFor: asks && open && record.state === "pending" ? answererOf(record.options, by) : null,
      wait: asks && open && record.state === "pending" ? id : null,
      pictures: picturesOf(record.result?.artifacts, toView),
      commit: asks ? null : commitOf(outputs),
      pullRequest: pullRequestOf(outputs),
      checks,
      answer,
      cost: null,
    };
  };

  // The name that the engine is going to give it. See named in helpers.ts of packages/recipes.
  const idIn = (id: string, round: number) => {
    let name = round > 1 && !id.endsWith(`-${round}`) ? `${id}-${round}` : id;
    while (round > 1 && taken.has(name)) name += `-${round}`;
    return name;
  };

  // The groups of steps of a job in one round.
  const chains = new Map<string, Step[][]>();
  function chainOf(job: string, round: number): Step[][] {
    const at = key(job, round);
    const known = chains.get(at);
    if (known) return known;
    const placeOf = (id: string) => labelOf(recipe, baseOf(id, round)).place;
    const groups = together(ran.get(at) ?? [], (record) => (isNamed(baseOf(idOf(record), round)) ? placeOf(idOf(record)) : -1)).map((group) => group.map((record) => happened(record, round, group.length)));
    // Code that fails is not stored as a step.
    if (failedStep && failedAt === at && !groups.flat().some(({ id }) => id === failedStep)) {
      const base = baseOf(failedStep, round);
      groups.push([{ ...planned(failedStep, base, round, labelOf(recipe, base).label, "failed"), ...madeBy(base), summary: firstLine(run?.failure ? plainFailure(run.failure) : null) }]);
    }
    chains.set(at, groups);

    const said = loopOf(job)?.verdicts.get(round);
    // What a gate asks when it stalls comes after what it judged.
    const judged = groups.flat().findLast(({ id }) => !ASKED.test(id.split("/")[1] ?? ""));
    if (said && judged) {
      const { verdict, short } = said;
      Object.assign(judged, { verdict, summary: verdict.passed ? (judged.summary ?? short) : (short ?? judged.summary) });
    }
    if (shape && !hasEnded(job, round)) {
      // The last group that the recipe declares says how far the job is. A step of its own in between says nothing.
      const placeIn = (group: Step[]) => Math.max(...group.map(({ id }) => placeOf(id)));
      const last = groups.findLast((group) => placeIn(group) >= 0) ?? [];
      const reached = last.length ? placeIn(last) : -1;
      const ready = between && startsAfter(job, round).every(({ state }) => state === "done");
      const came = new Set(last.map(({ id }) => baseOf(id, round)).flatMap((id) => [id, id.replace(ROUND, "")]));
      // A step that a run may not need is not promised.
      const rest = shape.steps.flatMap(({ names, sometimes }, place) => {
        const own = Object.entries(names).filter(([id]) => id.startsWith(`${job}/`) && !came.has(id) && !taken.has(idIn(id, round)));
        return sometimes || place < reached || (place === reached && last !== groups.at(-1)) || !own.length ? [] : [{ place, own }];
      });
      const working = rest.find(({ place }) => place > reached);
      for (const { place, own } of rest) {
        const steps = own.map(([id, label]) => ({
          ...planned(idIn(id, round), id, round, label, !open ? "skipped" : ready && place === working?.place ? "running" : "pending"),
          ...madeBy(id),
          ...(open && !records.length && circleOf(job) ? { repeats: true } : {}),
        }));
        if (place === reached) last.push(...steps);
        else groups.push(steps);
      }
    }
    const sent = round > 1 ? closedIn(job, round - 1).flatMap(({ goto, why }) => (goto === job && why ? why : [])) : [];
    if (sent.length) for (const step of groups[0] ?? []) step.sentBack = sent.join("\n\n");
    return groups;
  }

  // A job without a step to show passes on what it waits for.
  const endsOf = (job: string, round: number): Step[] => chainOf(job, round).at(-1) ?? startsAfter(job, round);
  // The last round up to this one that a job has a place in.
  const latest = (job: string, upTo: number) => {
    let round = upTo;
    while (round > 1 && !isIn(job, round)) round -= 1;
    return round;
  };
  function startsAfter(job: string, round: number): Step[] {
    const circle = circleOf(job);
    const isInside = (need: string) => circle?.has(need) ?? false;
    const needs = needsOf(job).flatMap((need) => {
      if (isInside(need)) return endsOf(need, latest(need, round));
      // What a later round needs from outside was there before the first one.
      return round > 1 ? [] : endsOf(need, latest(need, lastOf(need)));
    });
    // A round begins when all of the one before it ended.
    const begins = round > 1 && !needsOf(job).some((need) => isInside(need) && isIn(need, round));
    const before = begins ? [...circle!].filter((other) => isIn(other, round - 1)) : [];
    const ends = before.filter((other) => !before.some((next) => needsOf(next).includes(other)));
    return [...new Set([...needs, ...ends.flatMap((other) => endsOf(other, round - 1))])];
  }

  // Every job in each of its rounds, and the jobs of a loop round by round.
  const places = jobs.flatMap((job) => {
    const circle = circleOf(job);
    const members = circle ? jobs.filter((other) => circle.has(other)) : [job];
    if (members[0] !== job) return [];
    return Array.from({ length: lastOf(job) }, (_, index) => index + 1).flatMap((round) => members.filter((member) => isIn(member, round)).map((member) => ({ job: member, round })));
  });
  const lines = places.flatMap(({ job, round }) =>
    chainOf(job, round).flatMap((group, index, groups) => {
      const before = index ? groups[index - 1]! : startsAfter(job, round);
      return group.flatMap(({ id: to }) => before.map(({ id: from }) => ({ from, to })));
    }),
  );
  return {
    steps: places.flatMap(({ job, round }) => chainOf(job, round).flat()),
    lines: direct(lines),
  };
}
