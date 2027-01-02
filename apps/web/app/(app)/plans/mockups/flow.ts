import { isOpen, type Step, type StepState } from "@anvil/server/recipes/steps";
import type { RunView } from "@/lib/recipes/view";

// What the mockups read of a flow. A snapshot has only this, and a run of the person is cut down to it.
export type FlowStep = Pick<Step, "id" | "base" | "round" | "label" | "kind" | "model" | "summary" | "state" | "startedAt" | "endedAt" | "waitsFor" | "verdict" | "checks"> & {
  // An earlier round sent the work back to it.
  cameBack: boolean;
};
export type Flow = Pick<RunView, "title" | "flow" | "asked" | "state" | "createdAt" | "updatedAt" | "failure" | "lines"> & { steps: FlowStep[] };

// One or more steps that a person thinks of as one: an automation with the small ones around it, such as the checks with
// what sends the work there and what cleans up after them.
export type Stage = { id: string; base: string; label: string; round: number; lead: FlowStep; steps: FlowStep[]; start: number | null; end: number | null };
// What ran at the same time: each branch is its stages in order.
export type Group = { round: number; branches: Stage[][] };
type Round = { round: number; stages: Stage[]; start: number | null; end: number | null; back: Stage | undefined };
export type Reading = {
  flow: Flow;
  open: boolean;
  from: number;
  now: number;
  stages: Stage[];
  // Which stage comes right after which.
  links: (readonly [Stage, Stage])[];
  rounds: Round[];
  groups: Group[];
  rows: { base: string; label: string; lead: FlowStep; beside: string[] }[];
  // What counts now: what failed, what waits and what runs.
  current: Stage[];
};

export const AHEAD: StepState[] = ["pending", "skipped"];
const URGENT: StepState[] = ["failed", "yours", "stuck", "bot", "running", "waiting", "starting", "canceled"];
export const wentBack = ({ verdict }: FlowStep) => verdict !== undefined && !verdict.passed;
const plainLabel = (label: string) => label.replace(/ · round \d+$/, "");
const jobOf = (base: string) => base.split("/")[0]!;
const unique = <Kind,>(items: Kind[]) => [...new Set(items)];

// When each step began. An automation that took no time of its own has only its end, so it began when the last one before it was done.
function startsOf({ steps, lines, createdAt }: Flow) {
  const ends = new Map(steps.map(({ id, endedAt }) => [id, endedAt ? Date.parse(endedAt) : null]));
  return new Map(
    steps.map(({ id, state, startedAt, endedAt }) => {
      if (startedAt) return [id, Date.parse(startedAt)];
      if (AHEAD.includes(state)) return [id, null];
      const before = lines.flatMap(({ from, to }) => (to === id ? (ends.get(from) ?? []) : []));
      const begun = before.length ? Math.max(...before) : Date.parse(createdAt);
      return [id, endedAt ? Math.min(begun, Date.parse(endedAt)) : begun];
    }),
  );
}

// The flow as it was at a moment, with nothing that only came later. A later round was not known then, so it is not there.
export function asOf(flow: Flow, at: number): Flow {
  if (at >= Date.parse(flow.updatedAt)) return flow;
  const starts = startsOf(flow);
  const begun = (step: FlowStep) => (starts.get(step.id) ?? Infinity) <= at;
  const round = Math.max(1, ...flow.steps.filter(begun).map((step) => step.round));
  const met = new Set(flow.steps.filter(begun).map(({ base }) => base));
  const steps = flow.steps.flatMap((step): FlowStep[] => {
    if (begun(step)) {
      if (step.endedAt && Date.parse(step.endedAt) <= at) return [step];
      const state = step.kind === "decision" ? "yours" : step.checks.length ? "waiting" : "running";
      return [{ ...step, state, startedAt: new Date(starts.get(step.id)!).toISOString(), endedAt: null, summary: null, verdict: undefined, waitsFor: state === "yours" ? "you" : null }];
    }
    if (step.cameBack || met.has(step.base)) return [];
    met.add(step.base);
    return [{ ...step, round, state: "pending", startedAt: null, endedAt: null, summary: null, verdict: undefined, checks: [] }];
  });
  const kept = new Set(steps.map(({ id }) => id));
  // What came before a step, past those that were not known yet.
  const before = (id: string): string[] => unique(flow.lines.flatMap(({ from, to }) => (to !== id ? [] : kept.has(from) ? [from] : before(from))));
  return { ...flow, state: "running", failure: null, steps, lines: steps.flatMap(({ id }) => before(id).map((from) => ({ from, to: id }))) };
}

function stagesOf(flow: Flow) {
  const { steps, lines } = flow;
  const starts = startsOf(flow);
  const byId = new Map(steps.map((step) => [step.id, step]));
  const after = (id: string) => lines.filter(({ from }) => from === id);
  const before = (id: string) => lines.filter(({ to }) => to === id);
  // What cleans up at the end says round 1, but it came after the last round, and that is where a person looks for it.
  const rounds = new Map<string, number>();
  for (const { id, round } of steps) rounds.set(id, Math.max(round, ...before(id).map(({ from }) => rounds.get(from) ?? 1)));

  const joined = new Map<string, FlowStep[]>();
  for (const step of steps) {
    const [only, ...more] = before(step.id);
    const last = only && !more.length ? byId.get(only.from) : undefined;
    const goesOn =
      last && after(last.id).length === 1 && last.kind === "automation" && step.kind === "automation" &&
      jobOf(last.base) === jobOf(step.base) && rounds.get(last.id) === rounds.get(step.id);
    joined.set(step.id, goesOn ? joined.get(last.id)! : []);
    joined.get(step.id)!.push(step);
  }
  const stageOf = new Map<FlowStep[], Stage>();
  for (const members of new Set(joined.values())) {
    const main = members.find(({ base, checks }) => checks.length || base === `${jobOf(base)}/${jobOf(base)}`) ?? members[0]!;
    const lead = URGENT.flatMap((state) => members.find((step) => step.state === state) ?? [])[0] ?? members.find(wentBack) ?? members.find(({ state, verdict }) => state === "done" && verdict) ?? main;
    const began = members.flatMap(({ id }) => starts.get(id) ?? []);
    const ended = members.map(({ endedAt }) => endedAt);
    const isOver = ended.every(Boolean);
    stageOf.set(members, {
      id: main.id, base: main.base, label: plainLabel(main.label), round: rounds.get(main.id)!, lead, steps: members,
      start: began.length ? Math.min(...began) : null,
      end: isOver ? Math.max(...ended.map((at) => Date.parse(at!))) : null,
    });
  }
  const of = (id: string) => stageOf.get(joined.get(id)!)!;
  const links = lines.map(({ from, to }) => [of(from), of(to)] as const).filter(([from, to]) => from !== to);
  return { stages: [...stageOf.values()], links };
}

function groupsOf(stages: Stage[], links: (readonly [Stage, Stage])[]) {
  const next = (stage: Stage) => unique(links.flatMap(([from, to]) => (from === stage ? to : [])));
  const last = (stage: Stage) => unique(links.flatMap(([from, to]) => (to === stage ? from : [])));
  const branch = (first: Stage) => {
    const all = [first];
    for (let on = next(first); on.length === 1 && last(on[0]!).length === 1; on = next(on[0]!)) all.push(on[0]!);
    return all;
  };
  const found = new Map<string, Group>();
  for (const starts of [stages.filter((stage) => !last(stage).length), ...stages.map(next)]) {
    if (starts.length > 1) found.set(starts.map(({ id }) => id).join(), { round: starts[0]!.round, branches: starts.map(branch) });
  }
  return [...found.values()];
}

// Everything that the looks say, so that they only differ in how they show it.
export function read(flow: Flow, now: number): Reading {
  const { stages, links } = stagesOf(flow);
  const groups = groupsOf(stages, links);
  const open = isOpen(flow);
  const rounds = unique(stages.map(({ round }) => round)).sort((a, b) => a - b).map((round) => {
    const own = stages.filter((stage) => stage.round === round);
    const [began, ended] = [own.flatMap(({ start }) => start ?? []), own.filter(({ start }) => start !== null).map(({ end }) => end)];
    return {
      round, stages: own,
      start: began.length ? Math.min(...began) : null,
      end: ended.length && ended.every((at) => at !== null) ? Math.max(...ended) : null,
      back: own.find(({ steps }) => steps.some(wentBack)),
    };
  });
  const rows = [...Map.groupBy(stages, ({ base }) => base)].map(([base, own]) => ({
    base, label: own[0]!.label, lead: own[0]!.lead,
    beside: unique(groups.flatMap(({ branches }) => {
      const mine = branches.find((branch) => branch.some((stage) => stage.base === base));
      return mine ? branches.flatMap((branch) => (branch === mine ? [] : branch.map(({ label }) => label))) : [];
    })),
  }));
  const urgent = stages.filter(({ lead }) => URGENT.includes(lead.state));
  return { flow, open, from: Date.parse(flow.createdAt), now: open ? now : Date.parse(flow.updatedAt), stages, links, rounds, groups, rows, current: urgent };
}

// What a step said, without the marks of Markdown and without the word that its icon already says.
const plain = (text: string | null) => (text ?? "").replace(/[*`]/g, "").replace(/^Verdict: \w+\.\s*/i, "").trim();
export const reasonOf = ({ base, steps, lead }: Stage) =>
  plain((steps.find(wentBack) ?? (lead.state === "done" ? steps.find((step) => step.base === base)! : lead)).summary);

// Class names that never contradict each other, because nothing here sorts that out.
export const names = (...all: (string | false | undefined)[]) => all.filter(Boolean).join(" ");
