import type { DependencyGraph, PlanSpec } from "./spec";

type PlanStep = PlanSpec["steps"][number];

// A step of the plan with its number, and the numbers of the steps that have to end before it.
export type Stream = PlanStep & { number: number; needs: number[] };

const wordsOf = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);

// How much of the shorter text the other one says too, from 0 to 1.
function likeness(one: string, other: string) {
  const [short, long] = [wordsOf(one), wordsOf(other)].sort((a, b) => a.size - b.size);
  return short!.size ? [...short!].filter((word) => long!.has(word)).length / short!.size : 0;
}

// The part of the diagram that each step is, matched by its words. Null if a step has none of its own, because then the
// arrows do not say what every step waits for. A check at the end needs none: it waits for all the others.
function partsOf(steps: PlanStep[], { nodes }: DependencyGraph) {
  const pairs = steps
    .flatMap(({ title }, step) => nodes.map(({ id, label }) => ({ step, id, score: likeness(title, label) })))
    .filter(({ score }) => score >= 0.5)
    .sort((a, b) => b.score - a.score);
  const parts = new Map<number, string>();
  for (const { step, id } of pairs) {
    if (!parts.has(step) && ![...parts.values()].includes(id)) parts.set(step, id);
  }
  const lastChange = steps.findLastIndex(({ changes }) => changes !== null);
  return steps.every((_, step) => parts.has(step) || step > lastChange) ? parts : null;
}

function needsInGraph(steps: PlanStep[], graph: DependencyGraph) {
  const parts = partsOf(steps, graph);
  if (!parts) return null;
  const stepOf = new Map([...parts].map(([step, id]) => [id, step + 1]));
  // A part that is no step passes on what it waits for.
  const before = (id: string): number[] => graph.edges.flatMap(([from, to]) => (to === id ? (stepOf.get(from) ?? before(from)) : []));
  return steps.map((_, step) => {
    const part = parts.get(step);
    return part === undefined ? [...stepOf.values()].sort((a, b) => a - b) : [...new Set(before(part))].sort((a, b) => a - b);
  });
}

// What each step waits for: what the plan says in its steps, or else the arrows of its dependency graph, or else the
// step before it.
export function streamsOf({ steps, diagram, second_diagram }: Pick<PlanSpec, "steps"> & Partial<PlanSpec>): Stream[] {
  const graph = [diagram, second_diagram].find((item) => item?.layout === "dependency-graph");
  const needs = steps.some(({ after }) => after)
    ? steps.map(({ after }) => after ?? [])
    : ((graph && needsInGraph(steps, graph)) ?? steps.map((_, index) => (index ? [index] : [])));
  return steps.map((step, index) => ({ ...step, number: index + 1, needs: needs[index]! }));
}

// The streams that run at the same time, one group after the other.
export function wavesOf(streams: Stream[]) {
  const waves: Stream[][] = [];
  let left = streams;
  while (left.length) {
    const ready = left.filter(({ needs }) => !left.some(({ number }) => needs.includes(number)));
    if (!ready.length) throw new Error(`These steps wait for each other: ${left.map(({ number }) => number).join(", ")}`);
    waves.push(ready);
    left = left.filter((stream) => !ready.includes(stream));
  }
  return waves;
}

// A step at the end that changes nothing is part of the last check of a flow, and not a stream of its own.
export function splitChecks(streams: Stream[]) {
  const isCheck = ({ number, changes }: Stream) => changes === null && !streams.some(({ needs }) => needs.includes(number));
  const work = streams.filter((stream) => !isCheck(stream));
  return work.length ? { work, checks: streams.filter(isCheck) } : { work: streams, checks: [] };
}

// Small work, and a step that only checks, use the smaller model in a flow.
export const isSmall = ({ simple, changes }: Pick<PlanStep, "simple" | "changes">) => simple === true || changes === null;

const letters = (index: number): string => (index < 26 ? "" : letters(Math.floor(index / 26) - 1)) + String.fromCharCode(65 + (index % 26));

// The line of work that each step belongs to, as a letter. Its steps go one after the other, and lines go side by side.
// The checks at the end of a flow belong to none.
export function lanesOf(streams: Stream[]) {
  const lanes: number[][] = [];
  for (const { number, needs } of wavesOf(splitChecks(streams).work).flat()) {
    const lane = lanes.find((steps) => needs.includes(steps.at(-1)!));
    if (lane) lane.push(number);
    else lanes.push([number]);
  }
  lanes.sort(([one], [other]) => one! - other!);
  return new Map(lanes.flatMap((steps, index) => steps.map((number) => [number, letters(index)] as const)));
}

const listed = new Intl.ListFormat("en");

// How the steps go as a flow, for who decides it.
export function flowInWords(spec: Parameters<typeof streamsOf>[0]) {
  const waves = wavesOf(splitChecks(streamsOf(spec)).work).map((wave) => {
    const numbers = listed.format(wave.map(({ number }) => String(number)));
    return wave.length > 1 ? `steps ${numbers} at the same time` : `step ${numbers}`;
  });
  const words = [...waves, "one check of the result"].join(", then ");
  return `${words[0]!.toUpperCase()}${words.slice(1)}.`;
}
