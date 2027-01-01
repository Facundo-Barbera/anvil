import "server-only";
import { row, rows } from "../database/client";
import { nothing, sql } from "../database/sql";
import { isRecord } from "../http";
import { shortTitle } from "../threads/title";
import { costsOf, type Spent } from "./costs";
import { joinedRecords, type RecipeRun } from "./runs";
import { graphOf } from "./steps";
import { declaredBy } from "./stored";

const LISTED = 20;

type Wanted = { runs: string[]; before: string | null };

// Null for what is no question.
export function readWanted(value: unknown): Wanted | null {
  if (!isRecord(value)) return null;
  const { runs = [], before = null } = value;
  if (!Array.isArray(runs) || !runs.every((id) => typeof id === "string")) return null;
  if (before !== null && (typeof before !== "string" || Number.isNaN(Date.parse(before)))) return null;
  return { runs, before };
}

function inMinutes(ms: number) {
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

const rounded = (value: number) => Math.round(value * 10_000) / 10_000;
const inNumbers = <T extends Spent>(cost: T) => ({ ...cost, model_usd: rounded(cost.model_usd), machine_hours: rounded(cost.machine_hours), machine_usd: rounded(cost.machine_usd) });

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

const about = ({ id, recipe, version, asked, state, created_at }: RecipeRun) => ({ id, recipe, version, title: shortTitle(asked ?? recipe), state, started_at: created_at });

// The steps and rounds are the ones that the page of the run shows.
async function timesOf(run: RecipeRun, declares: Awaited<ReturnType<typeof declaredBy>>) {
  const recipe = declares(run);
  const { steps } = graphOf({ run, recipe: recipe && { ...recipe, version: run.version }, records: await joinedRecords([run.id]) });
  const cost = await costsOf(run.id, steps);
  const turns = steps
    .map(({ base, round, state, threadId, startedAt, endedAt, verdict }) => ({
      step: base, round, state, threadId, startedAt, endedAt,
      ...(verdict ? { passed: verdict.passed, said: verdict.feedback ?? verdict.summary } : {}),
    }))
    .filter(({ startedAt, endedAt }) => startedAt ?? endedAt)
    .toSorted((a, b) => Date.parse((a.startedAt ?? a.endedAt)!) - Date.parse((b.startedAt ?? b.endedAt)!));

  // What was canceled or still runs has no time of its own yet, but while it ran nothing was idle.
  const ended = turns.filter(({ state }) => state === "done" || state === "failed");
  const last = Math.max(...ended.flatMap(({ endedAt }) => (endedAt ? [Date.parse(endedAt)] : [])));
  const worked = turns.flatMap(({ step, startedAt, endedAt }) =>
    startedAt ? [{ step, from: Date.parse(startedAt), to: Math.min(endedAt ? Date.parse(endedAt) : Infinity, last) }] : [],
  ).filter(({ from, to }) => from < to);
  const moments = [...new Set([...worked.flatMap(({ from, to }) => [from, to]), ...(worked.length ? [last] : [])])].toSorted((a, b) => a - b);
  const spans = moments.slice(1).map((to, index) => {
    const from = moments[index]!;
    return { ms: to - from, steps: worked.filter((other) => other.from <= from && other.to >= to).map(({ step }) => step) };
  });
  const tookOf = ({ startedAt, endedAt }: (typeof turns)[number]) => (startedAt && endedAt ? Date.parse(endedAt) - Date.parse(startedAt) : 0);

  return {
    ...about(run),
    rounds: Math.max(0, ...turns.map(({ round }) => round)),
    total: inMinutes(sum(spans.map(({ ms }) => ms))),
    gaps: inMinutes(sum(spans.filter(({ steps }) => !steps.length).map(({ ms }) => ms))),
    cost: inNumbers(cost.total),
    cost_by_round: cost.rounds.map(inNumbers),
    most_at_once: Math.max(0, ...spans.map(({ steps }) => steps.length)),
    // All the rounds of a step together, under the name of its first one.
    steps: [...Map.groupBy(steps, ({ base }) => base)].flatMap(([base, [first]]) => {
      const own = ended.filter(({ step }) => step === base);
      if (!own.length) return [];
      const alone = spans.filter((span) => span.steps.length && span.steps.every((step) => step === base));
      return [{ step: base, label: first!.label, times: own.length, took: inMinutes(sum(own.map(tookOf))), alone: inMinutes(sum(alone.map(({ ms }) => ms))) }];
    }),
    turns: turns.map(({ threadId, startedAt, endedAt, ...turn }) => ({
      ...turn,
      thread_id: threadId,
      started_at: startedAt,
      ended_at: endedAt,
      // A step of code is stored when it ends, so how long it took is not known.
      took: startedAt && endedAt ? inMinutes(Date.parse(endedAt) - Date.parse(startedAt)) : null,
    })),
  };
}

// The flows of the person and the project of a thread, and no others: a list of them, or the times of those it names.
export async function flowHistory(threadId: string, { runs: ids, before }: Wanted) {
  const thread = (await row<{ owner_id: string; project_id: string | null; is_test: boolean }>("Loading the thread", sql`
    select owner_id, project_id, is_test from threads where id = ${threadId}`))!;
  if (!thread.project_id) return { runs: [] };

  const wanted = ids.length
    ? sql`and r.id = any(${ids}) order by r.created_at desc`
    : sql`${before ? sql`and r.created_at < ${before}` : nothing} and r.is_test = ${thread.is_test} order by r.created_at desc limit ${LISTED}`;
  const runs = await rows<RecipeRun>("Loading the flows", sql`
    select r.* from recipe_runs r where r.owner_id = ${thread.owner_id} and r.project_id = ${thread.project_id} and not hidden(r) ${wanted}`);
  if (!ids.length) return { runs: runs.map(about) };
  const declares = await declaredBy(runs);
  return { runs: await Promise.all(runs.map((run) => timesOf(run, declares))) };
}
