import type { ThreadSummary } from "@/lib/delegation/sources";
import type { ListedPlan } from "@/lib/plans/list";
import type { RunSummary } from "@/lib/recipes/view";
import { forYou, isOpen } from "@anvil/server/recipes/steps";
import type { Flow } from "@/app/(app)/plans/mockups/flow";
import { runLook } from "@/app/(app)/flows/looks";
import { lookOf } from "@/app/(app)/threads/state-label";

// The five things a person wants to know, in the order they want to know them. Every proposal speaks with these.
export type Tone = "you" | "working" | "blocked" | "done" | "quiet";
export const toneNames: Record<Tone, string> = { you: "Needs you", working: "Working", blocked: "Blocked", done: "Finished", quiet: "Out of the way" };
export type Kind = "thread" | "plan" | "flow";
export type Outline = { goal: string | null; steps: { title: string; changes: string | null; check: string | null }[] };

// One piece of work, whatever it grew into. `kind` is how far it got.
export type Item = {
  id: string;
  kind: Kind;
  title: string;
  project: string;
  by: string;
  tone: Tone;
  // The state in the exact words of anvil.
  word: string;
  // It goes on by itself, but what it waits for is not an agent: checks on GitHub, or room for a machine.
  still: boolean;
  // What it asks, what runs now, or why it stopped.
  note: string | null;
  // When this state began.
  since: string;
  thread: { id: string; opening: string; word: string; said: string | null } | null;
  plan: { id: string; version: number; word: string; approved: boolean; outline: Outline | null } | null;
  run: { id: string; name: string; word: string; flow: Flow | null } | null;
  // Where it is in anvil. A recorded one is of the test account, and nobody else can open it.
  open: { href: string; label: string } | null;
};

export type World = {
  at: number;
  recorded: boolean;
  items: Item[];
  // How many are quiet, also those that are not in `items`.
  projects: { name: string; repository: string | null; quiet: number }[];
  quiet: Record<Kind, number>;
};

export type SeenThread = Pick<
  ThreadSummary,
  | "id" | "title" | "opening" | "state" | "place" | "runId" | "unread" | "settledAt" | "snoozedUntil" | "stopped" | "waitingFor" | "projectName" | "createdByName" | "updatedAt" | "latestPlan"
  | "planApproved" | "notAchieved" | "notPushed" | "conflict" | "turns" | "silentMs" | "stalledSince" | "noRoom" | "outOfLimit"
> & { said?: string | null };
export type SeenPlan = Pick<ListedPlan, "id" | "title" | "project" | "author_name" | "version" | "state" | "detail" | "run_id" | "is_step" | "updated_at"> & { outline?: Outline | null };
export type SeenRun = Pick<RunSummary, "id" | "title" | "flow" | "state" | "projectName" | "by" | "createdAt" | "updatedAt" | "failure" | "stuck" | "stalledSince" | "now" | "plans"> & {
  heldUp: { reason: string } | null;
  asks: { ask: string; waitsFor: string }[];
  supersededBy?: { label: string };
  steps?: Flow | null;
};

export const NO_PROJECT = "No project";
const HOUR = 3_600_000;
// A failure is news for three days. What ended well is news until somebody looked at it, and a flow, which does not know
// who looked, for half a day.
const NEWS_MS = { blocked: 72 * HOUR, seen: 72 * HOUR, flow: 12 * HOUR };

type State = Pick<Item, "tone" | "word" | "note" | "since"> & { still?: boolean };

function stateOfThread(thread: SeenThread, at: number): State {
  const { word } = lookOf(thread as ThreadSummary);
  const { state, place, updatedAt: since, unread } = thread;
  const age = at - Date.parse(since);
  const open = state === "queued" || state === "running";
  const said = thread.said ?? null;
  if (place === "settled" || thread.snoozedUntil) return { tone: "quiet", word: thread.snoozedUntil ? "Snoozed" : word, note: null, since };
  if (state === "waiting") return { tone: "you", word: "Needs your approval", note: `Version ${thread.latestPlan} is ready, and nothing runs until you decide.`, since };
  const broken = thread.silentMs !== null || thread.stalledSince !== null || thread.notAchieved || thread.notPushed || (state === "failed" && !thread.stopped);
  if (broken && (open || age < NEWS_MS.blocked)) return { tone: "blocked", word, note: said, since: thread.stalledSince ?? since };
  if (open) return { tone: "working", word, still: Boolean(thread.noRoom ?? thread.outOfLimit), note: null, since: thread.turns.at(-1)?.startedAt ?? since };
  if (state === "done" && unread && age < NEWS_MS.seen) return { tone: "done", word, note: said, since };
  return { tone: "quiet", word, note: null, since };
}

function stateOfRun(run: SeenRun, at: number): State {
  const { word } = runLook(run as RunSummary);
  const { updatedAt: since, failure } = run;
  const age = at - Date.parse(since);
  const now = run.now.join(" and ") || null;
  if (run.plans.length) return { tone: "you", word: "Needs your approval", note: "A step of this flow wrote a plan, and waits for your decision.", since };
  const mine = run.asks.find((ask) => forYou(ask));
  if (mine) return { tone: "you", word: "Needs your answer", note: mine.ask, since };
  if (run.stuck || run.stalledSince) return { tone: "blocked", word, note: run.heldUp?.reason ?? now, since: run.stalledSince ?? since };
  if (isOpen(run)) return { tone: "working", word, still: run.asks.length > 0 || Boolean(run.heldUp), note: now, since: run.createdAt };
  if (run.state === "failed" && run.supersededBy) return { tone: "quiet", word: `Failed, ${run.supersededBy.label.toLowerCase()} in a newer run`, note: null, since };
  if (run.state === "failed" && age < NEWS_MS.blocked) return { tone: "blocked", word, note: failure && `${failure.step ? `At “${failure.step}”: ` : ""}${failure.reason}`, since };
  if (run.state === "done" && age < NEWS_MS.flow) return { tone: "done", word, note: null, since };
  return { tone: "quiet", word, note: null, since };
}

const planWords: Record<SeenPlan["state"], string> = { draft: "Draft", waiting: "Waiting for approval", approved: "Approved", running: "Approved", finished: "Approved" };
const wordOfPlan = ({ state, detail }: SeenPlan) => (detail === "not_approved" ? "Not approved" : planWords[state]);

function stateOfPlan(plan: SeenPlan, thread: SeenThread | undefined, at: number): State {
  const work = thread && stateOfThread(thread, at);
  const since = plan.updated_at;
  if (plan.state === "waiting") return { tone: "you", word: "Needs your approval", note: `Version ${plan.version} is ready, and nothing runs until you decide.`, since };
  if (plan.detail === "reply") return { tone: "you", word: "Needs your answer", note: "Its thread asked you something.", since };
  if (work && thread.place !== "plan") return work;
  if (plan.state === "running") return { tone: "working", word: "Running", note: null, since };
  return { tone: "quiet", word: wordOfPlan(plan), note: null, since };
}

// A thread that wrote a plan, the plan, and the flow that the plan became are one piece of work, and so one item.
export function itemsOf({ threads, plans, runs }: { threads: SeenThread[]; plans: SeenPlan[]; runs: SeenRun[] }, at: number, recorded = false): Item[] {
  const threadOf = new Map(threads.map((thread) => [thread.id, thread]));
  const planOfRun = new Map(plans.flatMap((plan) => (plan.run_id && !plan.is_step ? [[plan.run_id, plan] as const] : [])));
  const known = new Set(runs.map(({ id }) => id));
  const planned = new Set(plans.map(({ id }) => id));
  const open = (href: string, label: string) => (recorded ? null : { href, label });
  // One that was only written down as a plan never was a conversation.
  const partOfThread = (thread: SeenThread | undefined): Item["thread"] =>
    thread && thread.place !== "plan" ? { id: thread.id, opening: thread.opening, word: lookOf(thread as ThreadSummary).word, said: thread.said ?? null } : null;
  const partOfPlan = (plan: SeenPlan): Item["plan"] => ({
    id: plan.id, version: plan.version, word: wordOfPlan(plan), approved: !["draft", "waiting"].includes(plan.state) && plan.detail !== "not_approved", outline: plan.outline ?? null,
  });
  const done = ({ still = false, ...state }: State) => ({ still, ...state });

  const ofRuns = runs.map((run): Item => {
    const plan = planOfRun.get(run.id);
    const thread = plan && partOfThread(threadOf.get(plan.id));
    return {
      id: run.id, kind: "flow", title: plan?.title ?? run.title, project: run.projectName, by: run.by, ...done(stateOfRun(run, at)),
      thread: thread ?? null, plan: plan ? partOfPlan(plan) : null,
      run: { id: run.id, name: run.flow, word: runLook(run as RunSummary).word, flow: run.steps ?? null },
      open: run.plans[0] ? open(`/plans/${run.plans[0]}`, "Read the plan") : open(`/flows/${run.id}`, run.asks.some((ask) => forYou(ask)) ? "Answer in anvil" : "Open the flow"),
    };
  });
  const ofPlans = plans.filter(({ run_id }) => !run_id || !known.has(run_id)).map((plan): Item => {
    const thread = threadOf.get(plan.id);
    return {
      id: plan.id, kind: "plan", title: plan.title, project: plan.project ?? NO_PROJECT, by: plan.author_name === "You" ? "you" : (plan.author_name ?? "a bot"), ...done(stateOfPlan(plan, thread, at)),
      thread: partOfThread(thread), plan: partOfPlan(plan), run: null,
      open: open(`/plans/${plan.id}`, plan.state === "waiting" ? "Read and decide" : "Open the plan"),
    };
  });
  // The threads of a flow are its steps, and show inside it.
  const ofThreads = threads.filter(({ id, runId, place }) => !runId && !planned.has(id) && ["current", "snoozed", "settled"].includes(place)).map((thread): Item => ({
    id: thread.id, kind: "thread", title: thread.title, project: thread.projectName ?? NO_PROJECT, by: thread.createdByName, ...done(stateOfThread(thread, at)),
    thread: partOfThread(thread), plan: null, run: null, open: open(`/threads/${thread.id}`, "Open the thread"),
  }));
  return [...ofRuns, ...ofPlans, ...ofThreads].sort((one, other) => Date.parse(other.since) - Date.parse(one.since));
}
