import { DRAWN_CLAIM, type Diagram, type PlanSpec } from "./spec";

type PlanStep = PlanSpec["steps"][number];

// A step of the plan with its number, and the numbers of the steps that have to end before it.
export type Stream = PlanStep & { number: number; needs: number[] };

// Words that say nothing about what a step works on.
const COMMON = new Set("a add all an and are as at be by for from in into is it its make new no not of on or that the this to use with".split(" "));

const wordsOf = (text: string) => new Set((text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter((word) => !COMMON.has(word)));

// How much of the shorter text the other one says too, from 0 to 1.
function likeness(one: string, other: string) {
  const [short, long] = [wordsOf(one), wordsOf(other)].sort((a, b) => a.size - b.size);
  return short!.size ? [...short!].filter((word) => long!.has(word)).length / short!.size : 0;
}

type Part = { id: string; label: string };
type Arrow = [from: string, to: string];

// The parts of a diagram and its arrows. A timeline has none, but in a lane a bar follows the one that ended before it, and
// what starts after the gate waits for all that ended before it.
function drawnIn(diagram: Diagram): { parts: Part[]; arrows: Arrow[] } {
  if (diagram.layout !== "timeline") return { parts: diagram.nodes, arrows: diagram.edges.map(([from, to]) => [from, to]) };
  const lanes = diagram.lanes.map(({ bars }, lane) => bars.map((bar, index) => ({ ...bar, id: `${lane}-${index}` })));
  const bars = lanes.flat();
  const { gate } = diagram;
  const pairs = (befores: typeof bars, afters: typeof bars) => afters.flatMap(({ id }) => befores.map((before): Arrow => [before.id, id]));
  return {
    parts: bars,
    arrows: [
      ...lanes.flatMap((lane) => lane.flatMap((bar) => pairs(lane.filter(({ to }) => to <= bar.from), [bar]))),
      ...(gate ? pairs(bars.filter(({ to }) => to <= gate.at), bars.filter(({ from }) => from >= gate.at)) : []),
    ],
  };
}

// The number of a step that a label starts with or names, such as "2. Schema" or "Schema (step 2)".
const numberIn = (label: string) => Number(/^\s*(\d+)[.):]\s/.exec(label)?.[1] ?? /\b(?:step|stream) (\d+)\b/i.exec(label)?.[1]);

// How surely a part of a diagram is this step: by its number, else by the title, else by what the step changes.
function sureness({ title, changes }: PlanStep, number: number, label: string) {
  if (numberIn(label) === number) return 3;
  const byTitle = likeness(title, label);
  if (byTitle >= 0.35) return 1 + byTitle;
  const byChanges = likeness(changes ?? "", label);
  return byChanges >= 0.5 ? byChanges : 0;
}

// The number of the step that each part of a diagram is. The surest pairs go first, and some parts and steps have none.
function stepsIn(steps: PlanStep[], parts: Part[]) {
  const pairs = steps
    .flatMap((step, index) => parts.map(({ id, label }) => ({ number: index + 1, id, score: sureness(step, index + 1, label) })))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score);
  const stepOf = new Map<string, number>();
  const found = new Set<number>();
  for (const { number, id } of pairs) {
    if (stepOf.has(id) || found.has(number)) continue;
    stepOf.set(id, number);
    found.add(number);
  }
  return stepOf;
}

// What the arrows of a diagram say that each step waits for. Null for a step they say nothing about.
function needsIn(steps: PlanStep[], diagram: Diagram): (number[] | null)[] {
  const { parts, arrows } = drawnIn(diagram);
  const stepOf = stepsIn(steps, parts);
  if (diagram.layout === "architecture") {
    // These arrows say who calls whom, not what is built first. So of two steps that are joined, the later one waits.
    const joined = arrows.flatMap(([from, to]) => {
      const [one, other] = [stepOf.get(from), stepOf.get(to)];
      return one && other ? [{ first: Math.min(one, other), then: Math.max(one, other) }] : [];
    });
    return steps.map((_, index) => {
      const needs = joined.flatMap(({ first, then }) => (then === index + 1 ? [first] : []));
      return needs.length ? needs : null;
    });
  }
  const partOf = new Map([...stepOf].map(([id, number]) => [number, id]));
  return steps.map((_, index) => {
    const part = partOf.get(index + 1);
    if (part === undefined || !arrows.length) return null;
    // A part that is no step passes on what it waits for.
    const seen = new Set([part]);
    const needs: number[] = [];
    for (const id of seen) {
      const number = id === part ? undefined : stepOf.get(id);
      if (number) needs.push(number);
      else for (const [from, to] of arrows) if (to === id) seen.add(from);
    }
    // Only a dependency graph says of a part without arrows to it that it can start right away.
    return needs.length || (diagram.layout === "dependency-graph" && seen.size === 1) ? needs : null;
  });
}

type Named = { number: number; title: string };

// If the title of a section names this step, by its number or its title.
export const namesStep = (section: string, { number, title }: Named) =>
  new RegExp(`\\b(step|stream) ${number}\\b`, "i").test(section) || section.toLowerCase().includes(title.toLowerCase());

const MENTION = /\b(?:steps?|streams?)\s+#?(\d+(?:(?:\s*(?:,|&|-|\u2013|and|or|to|through)\s*)+#?\d+)*)/gi;
// What comes right before a mention that is no dependency, such as "does not wait for step 2".
const APART = /(?:\bindependent(?:ly)? (?:of|from)|\bparallel (?:with|to)|\bsame time as|\balongside|\bunlike|(?:\bnot|n't|\bnever|\bwithout) (?:need|depend|wait|requir|touch)\w*(?: (?:on|for|the|any|of|from))*)\s+$/i;

// The steps a text names. "steps 1 to 3" names the ones in between too.
const mentionsIn = (text: string) =>
  [...text.matchAll(MENTION)].flatMap(({ 1: list, index }) => {
    if (APART.test(text.slice(0, index))) return [];
    const numbers = [...list!.matchAll(/\d+/g)].map(([number]) => Number(number));
    const [first, last] = [numbers[0]!, numbers.at(-1)!];
    const isRange = numbers.length === 2 && last > first && /-|\u2013|to|through/i.test(list!);
    return isRange ? Array.from({ length: last - first + 1 }, (_, index) => first + index) : numbers;
  });

const SEGMENT = String.raw`(?:\([\w-]+\)|\[[\w.-]+\]|[\w@.*-]+)`;
const PATH = new RegExp(`${SEGMENT}(?:/${SEGMENT})+|[\\w-][\\w.-]*\\.[a-z]+\\b`, "gi");
const FILE = /\.(?:tsx?|jsx?|mts|cts|mjs|cjs|sql|css|scss|html|json|jsonc|ya?ml|toml|mdx?|py|go|rs|rb|java|kt|swift|php|cs|c|h|cpp|sh|tf|proto|graphql|prisma|vue|svelte)$/i;
const ROOT = /^(?:packages|src|lib|docs|scripts|infra|supabase|components|modules|services|tests?)\//;
// Names that many folders have, and libraries that are named like a file.
const NO_FILE = /^(?:(?:index|page|layout|route|main|mod)\.\w+|readme\.md|(?:node|next|nuxt|vue|react|express|three|d3)\.js)$/i;

// The files and folders a text names. An app as a whole, such as apps/web, says only where the work is.
const pathsIn = (text: string) =>
  (text.replace(/\bhttps?:\/\/\S+/g, "").match(PATH) ?? [])
    .map((path) => path.replace(/^(?:@|\.{1,2})\//, "").replace(/\/\*.*$/, "").replace(/[.-]+$/, ""))
    .filter((path) => {
      if (path.includes("*") || path.startsWith("@")) return false;
      if (FILE.test(path)) return !NO_FILE.test(path);
      return ROOT.test(path) || (/^[a-z([]/i.test(path) && path.split("/").length > 2);
    });

// If they are the same, or one is in the other, or one is the end of the other, as in flow.ts and lib/plans/flow.ts.
const samePlace = (one: string, other: string) =>
  one === other || one.startsWith(`${other}/`) || other.startsWith(`${one}/`) || (FILE.test(one) && FILE.test(other) && (one.endsWith(`/${other}`) || other.endsWith(`/${one}`)));

// What a step waits for by its own words: the earlier steps that it names, and those that change a file it works with.
function needsInWords({ steps, details = [] }: Pick<PlanSpec, "steps" | "details">): number[][] {
  const named = steps.map(({ title }, index) => ({ number: index + 1, title }));
  const changed = steps.map(({ changes }) => pathsIn(changes ?? ""));
  return steps.map(({ title, changes, check }, index) => {
    const words = [title, changes ?? "", check].join("\n");
    // A section about several steps does not say which of them waits.
    const own = details.filter((section) => namesStep(section.title, named[index]!) && named.filter((step) => namesStep(section.title, step)).length === 1);
    const mentioned = new Set([words, ...own.map(({ text }) => text)].flatMap(mentionsIn));
    const paths = pathsIn(words);
    return named.slice(0, index).flatMap(({ number }) => (mentioned.has(number) || changed[number - 1]!.some((path) => paths.some((mine) => samePlace(path, mine))) ? [number] : []));
  });
}

// If a step is the other one, or comes after it.
function waitsFor(needs: number[][], number: number, other: number) {
  const seen = new Set([number]);
  for (const step of seen) for (const need of needs[step - 1]!) seen.add(need);
  return seen.has(other);
}

// The needs without what cannot be: a step that is not there, and one that waits for itself, also by way of others. In a
// circle the need that is least sure is left out, and then the one for a later step.
function withoutCircles(wanted: { needs: number[]; doubt: number }[]) {
  const needs = wanted.map((): number[] => []);
  const pairs = wanted
    .flatMap(({ needs: all, doubt }, index) => [...new Set(all)].map((need) => ({ number: index + 1, need, doubt })))
    .filter(({ need }) => Number.isInteger(need) && need >= 1 && need <= wanted.length)
    .sort((a, b) => a.doubt - b.doubt || Number(a.need > a.number) - Number(b.need > b.number));
  for (const { number, need } of pairs) if (!waitsFor(needs, need, number)) needs[number - 1]!.push(need);
  return needs.map((all) => all.sort((a, b) => a - b));
}

// What each step waits for: what the plan says in the step, or else the arrows of its diagrams, or else the words of the
// step. One that waits for nothing by any of them starts right away.
export function streamsOf(spec: Pick<PlanSpec, "steps"> & Partial<PlanSpec>): Stream[] {
  const { steps, diagram, second_diagram } = spec;
  // The diagram that anvil draws only repeats what the steps said when it was drawn.
  const diagrams = [diagram, second_diagram].flatMap((item) => (item && item.claim !== DRAWN_CLAIM ? [item] : []));
  const arrows = diagrams.sort((a, b) => Number(b.layout === "dependency-graph") - Number(a.layout === "dependency-graph")).map((item) => needsIn(steps, item));
  const words = needsInWords(spec);
  const changing = steps.flatMap(({ changes }, index) => (changes === null ? [] : [index + 1]));
  const needs = withoutCircles(
    steps.map(({ after }, index) => {
      if (after) return { needs: after, doubt: 0 };
      const drawn = arrows.find((all) => all[index])?.[index];
      if (drawn) return { needs: drawn, doubt: 1 };
      // A check at the end is one of the whole result.
      const isLast = changing.length > 0 && index + 1 > changing.at(-1)!;
      return { needs: isLast ? changing : words[index]!, doubt: 2 };
    }),
  );
  // Commits come along by way of the steps in between, so a need that was found and that another one covers is left out.
  // What a step without changes found does not, so that one stays.
  const isCovered = (need: number, all: number[]) => steps[need - 1]!.changes !== null && all.some((other) => other !== need && waitsFor(needs, other, need));
  return steps.map((step, index) => {
    const all = needs[index]!;
    return { ...step, number: index + 1, needs: step.after ? all : all.filter((need) => !isCovered(need, all)) };
  });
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

// A step that changes nothing and that no other waits for is part of the last check of a flow, and not a stream of its own.
// One that waits for nothing itself and has changes after it, or a plan without any, looks into something, so it is one.
export function splitChecks(streams: Stream[]) {
  const lastChange = streams.findLast(({ changes }) => changes !== null)?.number ?? Infinity;
  const isCheck = ({ number, changes, needs }: Stream) =>
    changes === null && (needs.length > 0 || number > lastChange) && !streams.some((other) => other.needs.includes(number));
  return { work: streams.filter((stream) => !isCheck(stream)), checks: streams.filter(isCheck) };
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
  const { work } = splitChecks(streamsOf(spec));
  const waves = wavesOf(work).map((wave) => {
    const numbers = listed.format(wave.map(({ number }) => String(number)));
    return wave.length > 1 ? `steps ${numbers} at the same time` : `step ${numbers}`;
  });
  const changes = work.some((stream) => stream.changes !== null);
  const joined = changes ? [...(work.length > 1 ? ["all their work put together"] : []), "a review and the checks at the same time"] : [];
  const words = ["a short try of what the checks need", ...waves, ...joined, "one check of the result"].join(", then ");
  return `${words[0]!.toUpperCase()}${words.slice(1)}.`;
}
