import "server-only";
import { asOf, type Flow } from "@/app/(app)/plans/mockups/flow";
import { directory, threads } from "@/lib/delegation/sources";
import { listPlans, planView } from "@/lib/plans/list";
import { getRun, listRuns } from "@/lib/recipes/view";
import type { Owner } from "@/lib/session";
import { readPlan } from "@anvil/server/plans/store";
import { itemsOf, NO_PROJECT, type Item, type Outline, type SeenPlan, type SeenRun, type SeenThread, type World } from "./items";
import recording from "./recorded.json";

// How many quiet items of each project are there to unfold. The rest is only counted: the real pages have it.
const QUIET = 40;

function worldOf(items: Item[], repositories: Map<string, string | null>, at: number, recorded: boolean): World {
  const quiet = new Map<string, number>();
  const shown = items.filter(({ tone, project }) => {
    if (tone !== "quiet") return true;
    quiet.set(project, (quiet.get(project) ?? 0) + 1);
    return quiet.get(project)! <= QUIET;
  });
  const names = new Set([...items.map(({ project }) => project), ...repositories.keys()]);
  const of = (kind: Item["kind"]) => items.filter((item) => item.kind === kind && item.tone === "quiet").length;
  return { at, recorded, items: shown, quiet: { thread: of("thread"), plan: of("plan"), flow: of("flow") }, projects: [...names].map((name) => ({ name, repository: repositories.get(name) ?? null, quiet: quiet.get(name) ?? 0 })) };
}

// Only what the mockups draw, so that a page does not send the pictures and the costs of each step.
const slim = (flow: Omit<Flow, "steps"> & { steps: (Omit<Flow["steps"][number], "cameBack"> & { sentBack?: string })[] }): Flow => ({
  title: flow.title, flow: flow.flow, asked: flow.asked, state: flow.state, createdAt: flow.createdAt, updatedAt: flow.updatedAt, failure: flow.failure, lines: flow.lines,
  steps: flow.steps.map(({ id, base, round, label, kind, model, summary, state, startedAt, endedAt, waitsFor, verdict, checks, sentBack }) => ({
    id, base, round, label, kind, model, summary, state, startedAt, endedAt, waitsFor, verdict, checks, cameBack: Boolean(sentBack),
  })),
});

async function outlineOf(id: string): Promise<Outline | null> {
  const plan = await readPlan(id);
  return plan?.spec.plan_type ? { goal: plan.spec.goal.summary, steps: plan.spec.steps.map(({ title, changes, check }) => ({ title, changes, check })) } : null;
}

// What the person has now. Only what has something to say is loaded whole. A quiet flow is asked for when it is opened.
async function mine(owner: Owner): Promise<World> {
  const at = Date.now();
  const [{ list }, runs, { plans }, projects] = await Promise.all([threads.list(owner.id), listRuns(owner), listPlans(owner.id, planView.parse({ size: 100, kept: "all" })), directory.projects()]);
  const items = await Promise.all(
    itemsOf({ threads: list, plans, runs }, at).map(async (item): Promise<Item> => {
      if (item.tone === "quiet") return item;
      const [run, outline] = await Promise.all([item.run && getRun(owner, item.run.id), item.plan && outlineOf(item.plan.id)]);
      return { ...item, run: item.run && { ...item.run, flow: run ? slim(run) : null }, plan: item.plan && { ...item.plan, outline } };
    }),
  );
  return worldOf(items, new Map(projects.map(({ name, repository }) => [name, repository])), at, false);
}

type Recorded = { at: string; ago: number; asOf?: boolean; thread?: SeenThread; plan?: SeenPlan; run?: Flow & { id: string; projectName: string; by: string } };

// A flow as its list would have said it at that moment.
function asListed(run: NonNullable<Recorded["run"]>): SeenRun {
  const going = run.steps.filter(({ state }) => ["running", "starting", "waiting"].includes(state));
  return {
    ...run, stuck: false, stalledSince: null, heldUp: null, plans: [], steps: run,
    // What it asked was not kept with the step, only how the step is called.
    asks: run.steps.filter(({ state }) => state === "yours").map(({ label }) => ({ ask: `“${label}” waits for your answer.`, waitsFor: "you" })),
    now: going.map(({ label }) => label.replace(/ · round \d+$/, "")),
  };
}

// Real work of the test account, each piece as it was at one moment of its own, and moved in time so that it reads as if
// that moment were now. It has every state at once, which no real account does for long.
function recorded(): World {
  const at = Date.now();
  const moved = (recording as unknown as Recorded[]).map(({ at: moment, ago, asOf: frozen, run, ...rest }) => {
    const by = at - ago * 60_000 - Date.parse(moment);
    const whole = { ...rest, run: run && frozen ? { ...run, ...asOf(run, Date.parse(moment)), updatedAt: moment } : run };
    return JSON.parse(JSON.stringify(whole).replace(/"(\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d))"/g, (_, time: string) => `"${new Date(Date.parse(time) + by).toISOString()}"`)) as typeof whole;
  });
  const items = itemsOf(
    { threads: moved.flatMap(({ thread }) => thread ?? []), plans: moved.flatMap(({ plan }) => plan ?? []), runs: moved.flatMap(({ run }) => (run ? asListed(run) : [])) },
    at, true,
  );
  return worldOf(items, new Map([["anvil", "Facundo-Barbera/anvil"], [NO_PROJECT, null]]), at, true);
}

// The person's own work, unless nothing of it goes on or waits: then there would be nothing to judge a mockup by.
export async function loadWorld(owner: Owner, asked: unknown) {
  if (asked === "recorded") return recorded();
  const own = await mine(owner);
  return asked === "mine" || own.items.some(({ tone }) => tone === "you" || tone === "working") ? own : recorded();
}
