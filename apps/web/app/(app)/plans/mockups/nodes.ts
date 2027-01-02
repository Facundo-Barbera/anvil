import { stepLook } from "../../flows/looks";
import type { Reading, Stage } from "./flow";

// A stage of the flow with every round it ran in, so that a round that repeats it never adds a node.
export type FlowNode = { key: string; label: string; stages: Stage[] };
export type NodeLine = { from: string; to: string };
// A round that sent the work back. Without `to` no other round began after it.
export type Return = { round: number; from: Stage; to: Stage | undefined };

const FIX = "Fix: ";

// The graph without its rounds. A fix belongs to the stage that it fixes, and only lines inside of a round are drawn, so
// none of them ever goes back.
export function nodesOf({ stages, links }: Reading): { nodes: FlowNode[]; lines: NodeLine[] } {
  const keyOf = ({ base, label }: Stage) => (label.startsWith(FIX) && stages.find((stage) => stage.label === label.slice(FIX.length))?.base) || base;
  const nodes = [...Map.groupBy(stages, keyOf)].map(([key, own]) => ({ key, label: own[0]!.label, stages: own.toSorted((a, b) => a.round - b.round) }));
  const lines: NodeLine[] = [];
  for (const [first, second] of links) {
    const [from, to] = [keyOf(first), keyOf(second)];
    if (first.round === second.round && from !== to && !reaches(lines, to, from) && !lines.some((line) => line.from === from && line.to === to)) lines.push({ from, to });
  }
  // What a longer way says already is not drawn again.
  return { nodes, lines: lines.filter((line) => !reaches(lines.filter((other) => other !== line), line.from, line.to)) };
}

export function reaches(lines: NodeLine[], from: string, to: string): boolean {
  const found = new Set([from]);
  for (const at of found) for (const line of lines) if (line.from === at) found.add(line.to);
  return from === to || found.has(to);
}

export const returnsOf = ({ rounds }: Reading): Return[] =>
  rounds.flatMap(({ round, back }, index) => {
    if (!back) return [];
    const next = rounds[index + 1]?.stages.toSorted((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity)) ?? [];
    return [{ round, from: back, to: next.find(({ steps }) => steps.some(({ cameBack }) => cameBack)) ?? next[0] }];
  });

type Box = { x: number; y: number; width: number; height: number };
type Spot = { id: string; lane: boolean };

// Sizes in px. The name of a node is 14 px, and every line of it 20 px high. At the least width
// “Did not pass” still has one line.
const LEAST = 130;
const MOST = { across: 220, down: 300 };
const GAP = 24;
const SPACE = 20;
const LANE = 8;
const AROUND = 12;
const LETTER = 8.4;
const SMALL = 7;
// The border and the padding of a node, and the icon and the number before the word of a round.
const INSIDE = 14;
const BEFORE = 30;
const ROW = 20;
// More rounds than this are counted in the first line.
export const SHOWN = 4;

// How many lines some words take, up to three.
function linesOf(words: string, most: number) {
  let [count, used] = [1, 0];
  for (const { length } of words.split(" ")) {
    if (used && used + 1 + length > most) [count, used] = [count + 1, length];
    else used += (used ? 1 : 0) + length;
  }
  return Math.min(3, count);
}

// With all the rounds that it can show, as the tallest of them are.
function heightOf({ label, stages }: FlowNode, width: number) {
  const rounds = stages.map(({ lead }) => linesOf(stepLook(lead).word, Math.floor((width - INSIDE - BEFORE) / SMALL)));
  const shown = rounds.length > SHOWN ? [1, ...rounds.toSorted((a, b) => b - a).slice(0, SHOWN - 1)] : rounds.length ? rounds : [1];
  return 14 + ROW * (linesOf(label, Math.floor((width - INSIDE) / LETTER)) + shown.reduce((sum, lines) => sum + lines, 0));
}

// Columns from left to right, or rows from top to bottom when it is `turned` for a narrow window. A line that goes further
// than the next column has a lane of its own in each one between, so it never passes behind a node.
export function place(nodes: FlowNode[], lines: NodeLine[], room: number, turned: boolean) {
  const depths = new Map<string, number>();
  const depthOf = (key: string): number => {
    if (!depths.has(key)) depths.set(key, Math.max(-1, ...lines.filter(({ to }) => to === key).map(({ from }) => depthOf(from))) + 1);
    return depths.get(key)!;
  };
  const columns: Spot[][] = Array.from({ length: Math.max(0, ...nodes.map(({ key }) => depthOf(key))) + 1 }, () => []);
  for (const { key } of nodes) columns[depthOf(key)]!.push({ id: key, lane: false });
  const parts = lines.flatMap(({ from, to }) => {
    const [first, last] = [depthOf(from), depthOf(to)];
    const lanes = Array.from({ length: last - first - 1 }, (_, index) => ({ id: `${from} ${to} ${index}`, lane: true }));
    lanes.forEach((lane, index) => columns[first + index + 1]!.push(lane));
    const way = [from, ...lanes.map(({ id }) => id), to];
    return way.slice(1).map((id, index) => ({ from: way[index]!, to: id, ends: id === to }));
  });
  // Each one near what it comes after, so that lines cross less.
  for (const [index, column] of columns.entries()) {
    const before = columns[index - 1];
    if (!before) continue;
    const middle = ({ id }: Spot) => {
      const places = parts.flatMap(({ from, to }) => (to === id ? before.findIndex((spot) => spot.id === from) : []));
      return places.reduce((sum, at) => sum + at, 0) / (places.length || 1);
    };
    column.sort((a, b) => middle(a) - middle(b));
  }

  const byKey = new Map(nodes.map((node) => [node.key, node]));
  const boxes = new Map<string, Box>();
  const between = (least: number, value: number, most: number) => Math.min(most, Math.max(least, Math.floor(value)));
  const wide = between(LEAST, (room - 2 * AROUND - (columns.length - 1) * GAP) / columns.length, MOST.across);
  const sized = columns.map((column) => {
    const lanes = column.filter(({ lane }) => lane).length;
    const width = turned ? between(LEAST, (room - 2 * AROUND - (column.length - 1) * SPACE - lanes * LANE) / (column.length - lanes), MOST.down) : wide;
    const sizes = column.map(({ id, lane }) => ({ id, width: lane && turned ? LANE : width, height: lane ? LANE : heightOf(byKey.get(id)!, width) }));
    const high = Math.max(...sizes.map(({ height }) => height));
    return { sizes: turned ? sizes.map((size) => ({ ...size, height: high })) : sizes, high, width };
  });
  const acrossOf = ({ sizes }: (typeof sized)[number]) => sizes.reduce((sum, size) => sum + (turned ? size.width : size.height), 0) + (sizes.length - 1) * SPACE;
  const across = Math.max(...sized.map(acrossOf));
  let along = AROUND;
  for (const column of sized) {
    let at = AROUND + (across - acrossOf(column)) / 2;
    for (const { id, width, height } of column.sizes) {
      boxes.set(id, turned ? { x: at, y: along, width, height } : { x: along, y: at, width, height });
      at += (turned ? width : height) + SPACE;
    }
    along += (turned ? column.high : column.width) + GAP;
  }
  const length = along - GAP + AROUND;
  const size = turned ? { width: across + 2 * AROUND, height: length } : { width: length, height: across + 2 * AROUND };

  const isLane = new Set(columns.flat().flatMap(({ id, lane }) => (lane ? id : [])));
  const edges = parts.map(({ from, to, ends }) => {
    const [a, b] = [boxes.get(from)!, boxes.get(to)!];
    const start = isLane.has(from) ? 0 : turned ? a.height : a.width;
    // Along the lines and across them, as if it always went from left to right.
    const [x, y, endX, endY] = turned ? [a.y + start, a.x + a.width / 2, b.y, b.x + b.width / 2] : [a.x + start, a.y + a.height / 2, b.x, b.y + b.height / 2];
    const point = (x: number, y: number) => (turned ? `${y} ${x}` : `${x} ${y}`);
    const [half, turn] = [endX - GAP / 2, Math.min(8, Math.abs(endY - y) / 2)];
    const way = Math.sign(endY - y);
    const bends = way ? `L${point(half - turn, y)}Q${point(half, y)} ${point(half, y + way * turn)}L${point(half, endY - way * turn)}Q${point(half, endY)} ${point(half + turn, endY)}` : "";
    const head = ends ? `M${point(endX, endY)}L${point(endX - 8, endY - 5)}L${point(endX - 8, endY + 5)}Z` : "";
    return { line: `M${point(x, y)}${bends}L${point(endX - (ends ? 4 : 0), endY)}`, head };
  });
  return { boxes, edges, ...size };
}
