// Places the nodes of a graph in columns from left to right: each one a column after the deepest one it comes after, and
// what can run at the same time one below the other. A line only ever goes to the next column. One that goes further has
// a lane of its own in each column between, so it stays straight and never passes behind a node. A loop goes back, so it
// has no say in any of that: it returns above all the rest.
// In a narrow window the same graph is turned: its columns are rows from top to bottom, with what can run at the same
// time side by side, and loops return on the left. Only what this gives back is turned, so below everything is said as
// from left to right.

export type Line = { from: string; to: string; kind?: "flow" | "loop"; label?: string };
// `rows` is how many lines of text a node has more than the others.
export type Item = { id: string; rows?: number };
// `head` is the drawing of its arrowhead, and x and y are the middle of its label, for which a turned graph has no room.
type Loop = { from: string; to: string; label?: string; d: string; head: string; x: number; y: number; width: number };
export type Box = { x: number; y: number; width: number; height: number };
type Point = [x: number, y: number];

const WIDTH = 208;
const HEIGHT = 96;
const ROW = 20;
const SPACE = 20;
// Turned, a node is as wide as the window lets it be, and one that is this narrow or less needs the height for its words.
const WIDTHS = [WIDTH, 176, 156, 136, 120, 104];
export const SLIM = 136;
const SLIM_HEIGHT = 128;
const SLIM_SPACE = 8;
const LANE = 14;
const GAP = 36;
const STEP = 10;
// Room for the head of a line, and around the whole graph.
const HEAD = 14;
const AROUND = 12;
const TURN = 8;
// The height that each loop takes above the nodes, the one of its label, how far from a corner of a node it starts or
// ends, and how far next to a node it passes when another one is above.
const RETURN = 40;
export const LABEL = 28;
// What a loop takes next to a turned graph.
const TRACK = 14;
const INSET = 20;
const ASIDE = 10;
// A line that is almost straight looks like a mistake.
const ALMOST = 20;
const STARTS = 6;
const SWEEPS = 12;

// The size of a node along the way of the lines and across it, and the room between two that are side by side.
type Shape = { along: number; across: number; space: number; turned: boolean };
type Spot = { id: string; column: number; lane: boolean; rows: number; before: Spot[]; after: Spot[] };

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
// More text makes a node higher, which in a turned graph is along the way.
const acrossOf = ({ lane, rows }: Spot, { across, turned }: Shape) => (lane ? 0 : across + (turned ? 0 : rows * ROW));
const alongOf = (column: Spot[], { along, turned }: Shape) => along + (turned ? Math.max(...column.map(({ rows }) => rows)) * ROW : 0);
const heightOf = (spot: Spot, shape: Shape) => (spot.lane ? LANE : acrossOf(spot, shape) + shape.space);

function columnsOf(items: Item[], lines: Line[]) {
  const ids = items.map(({ id }) => id);
  const spots = new Map<string, Spot>(items.map(({ id, rows = 0 }) => [id, { id, column: 0, lane: false, rows, before: [], after: [] }]));
  const known = new Set<string>();
  const depthOf = (id: string): number => {
    const spot = spots.get(id)!;
    if (!known.has(id)) {
      known.add(id);
      spot.column = Math.max(0, ...lines.filter(({ to }) => to === id).map(({ from }) => depthOf(from) + 1));
    }
    return spot.column;
  };
  ids.forEach(depthOf);
  const columns: Spot[][] = Array.from({ length: Math.max(0, ...ids.map(depthOf)) + 1 }, () => []);
  for (const spot of spots.values()) columns[spot.column]!.push(spot);
  for (const { from, to } of lines) {
    let last = spots.get(from)!;
    const goal = spots.get(to)!;
    while (last.column < goal.column) {
      const column = last.column + 1;
      const next: Spot = column === goal.column ? goal : { id: `${from} ${to} ${column}`, column, lane: true, rows: 0, before: [], after: [] };
      if (next !== goal) columns[column]!.push(next);
      last.after.push(next);
      next.before.push(last);
      last = next;
    }
  }
  return columns;
}

function crossingsOf(columns: Spot[][]) {
  let count = 0;
  for (const [index, column] of columns.entries()) {
    const places = new Map(columns[index + 1]?.map((spot, place) => [spot, place]));
    const ends = column.map(({ after }) => after.map((spot) => places.get(spot)!));
    for (const [at, own] of ends.entries()) {
      for (const lower of ends.slice(at + 1)) for (const a of own) for (const b of lower) if (a > b) count += 1;
    }
  }
  return count;
}

// An order without any crossing, or null if there is none. When one spot is above another, so is all that they are joined
// to in the next columns, and so on. Each pair that nothing decided yet stays as it came, or turns if that leads nowhere.
function withoutCrossings(columns: Spot[][]) {
  const under = new Map(columns.flat().map((spot) => [spot, new Set<Spot>()]));
  const put = (upper: Spot, lower: Spot) => {
    const added: [Spot, Spot][] = [];
    const next: [Spot, Spot][] = [[upper, lower]];
    for (let pair = next.pop(); pair; pair = next.pop()) {
      const [a, b] = pair;
      if (under.get(a)!.has(b)) continue;
      if (under.get(b)!.has(a)) {
        for (const [c, d] of added) under.get(c)!.delete(d);
        return false;
      }
      under.get(a)!.add(b);
      added.push(pair);
      for (const [ones, others] of [[a.after, b.after], [a.before, b.before]] as const) {
        for (const c of ones) for (const d of others) if (c !== d) next.push([c, d]);
      }
      for (const c of under.get(b)!) next.push([a, c]);
      for (const c of columns[a.column]!) if (under.get(c)!.has(a)) next.push([c, b]);
    }
    return true;
  };
  for (const column of columns) {
    for (const [index, a] of column.entries()) {
      for (const b of column.slice(index + 1)) if (!under.get(a)!.has(b) && !under.get(b)!.has(a) && !put(a, b) && !put(b, a)) return null;
    }
  }
  return columns.map((column) => column.toSorted((a, b) => under.get(b)!.size - under.get(a)!.size));
}

// For a graph that has to cross. Sorts each column by the mean place of its neighbours, there and back, from a few orders
// to start with, and keeps the best. The same graph always comes out the same.
function nearlyBest(columns: Spot[][]) {
  let seed = 1;
  const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let best = columns;
  let least = Infinity;
  for (let start = 0; start < STARTS && least; start += 1) {
    let now = start ? columns.map((column) => column.map((spot) => ({ spot, at: chance() })).sort((a, b) => a.at - b.at).map(({ spot }) => spot)) : columns;
    for (let sweep = 0; sweep < SWEEPS && least; sweep += 1) {
      const forward = sweep % 2 === 0;
      const next = [...now];
      for (let step = 1; step < next.length; step += 1) {
        const index = forward ? step : next.length - 1 - step;
        const places = new Map(next[forward ? index - 1 : index + 1]!.map((spot, place) => [spot, place]));
        const keys = new Map(
          next[index]!.map((spot, place) => {
            const beside = (forward ? spot.before : spot.after).map((other) => places.get(other)!);
            return [spot, beside.length ? mean(beside) : place];
          }),
        );
        // What is equal swaps places every other time, or it could never pass one another.
        const equal = sweep % 4 > 1 ? -1 : 1;
        const was = new Map(next[index]!.map((spot, place) => [spot, place * equal]));
        next[index] = next[index]!.toSorted((a, b) => keys.get(a)! - keys.get(b)! || was.get(a)! - was.get(b)!);
      }
      now = next;
      const count = crossingsOf(now);
      if (count < least) [best, least] = [now, count];
    }
  }
  return best;
}

// Spots on one straight line, and the tracks right above and below it.
type Track = { spots: Spot[]; y: number; above: Map<Track, number>; below: Map<Track, number> };

// Null when some track would have to be above and below another one.
function tracksOf(columns: Spot[][], groups: Spot[][], shape: Shape) {
  const tracks: Track[] = groups.map((spots) => ({ spots, y: 0, above: new Map(), below: new Map() }));
  const trackOf = new Map(tracks.flatMap((track) => track.spots.map((spot) => [spot, track])));
  for (const column of columns) {
    for (const [index, spot] of column.slice(1).entries()) {
      const upper = column[index]!;
      const [above, below] = [trackOf.get(upper)!, trackOf.get(spot)!];
      const apart = Math.max((heightOf(upper, shape) + heightOf(spot, shape)) / 2, above.below.get(below) ?? 0);
      above.below.set(below, apart);
      below.above.set(above, apart);
    }
  }
  const down: Track[] = [];
  const waits = new Map(tracks.map((track) => [track, track.above.size]));
  const ready = tracks.filter((track) => !track.above.size);
  for (let track = ready.pop(); track; track = ready.pop()) {
    down.push(track);
    for (const below of track.below.keys()) {
      waits.set(below, waits.get(below)! - 1);
      if (!waits.get(below)) ready.push(below);
    }
  }
  return down.length === tracks.length ? { down, trackOf } : null;
}

// The height of the middle of each spot. A line that is the only one at both of its ends is straight.
function heightsOf(columns: Spot[][], shape: Shape) {
  let groups = columns.flat().map((spot) => [spot]);
  let placed = tracksOf(columns, groups, shape)!;
  const links = columns.flat().flatMap((from) => from.after.map((to) => ({ from, to })));
  const single = links.filter(({ from, to }) => from.after.length === 1 && to.before.length === 1);
  for (const { from, to } of single.toSorted((a, b) => Number(b.from.lane && b.to.lane) - Number(a.from.lane && a.to.lane))) {
    const [one, other] = [from, to].map((spot) => groups.find((group) => group.includes(spot))!) as [Spot[], Spot[]];
    const joined = [...groups.filter((group) => group !== one && group !== other), [...one, ...other]];
    const next = tracksOf(columns, joined, shape);
    if (next) [groups, placed] = [joined, next];
  }

  // Halfway between as high and as low as each one can be, then near the middle of what it is joined to.
  const { down, trackOf } = placed;
  const up = down.toReversed();
  const top = new Map<Track, number>();
  for (const track of down) top.set(track, Math.max(0, ...[...track.above].map(([other, apart]) => top.get(other)! + apart)));
  const bottom = new Map<Track, number>();
  const last = Math.max(...top.values());
  for (const track of up) bottom.set(track, Math.min(last, ...[...track.below].map(([other, apart]) => bottom.get(other)! - apart)));
  for (const track of down) track.y = (top.get(track)! + bottom.get(track)!) / 2;

  const besideOf = new Map(
    down.map((track) => [track, track.spots.flatMap(({ before, after }) => [...before, ...after].map((spot) => trackOf.get(spot)!)).filter((other) => other !== track)]),
  );
  const within = (track: Track, y: number) =>
    Math.min(Math.max(y, ...[...track.above].map(([other, apart]) => other.y + apart)), ...[...track.below].map(([other, apart]) => other.y - apart));
  for (let round = 0; round < 24; round += 1) {
    for (const track of round % 2 ? up : down) {
      const beside = besideOf.get(track)!;
      if (beside.length) track.y = within(track, mean(beside.map(({ y }) => y)));
    }
  }
  for (const track of down) {
    track.y = Math.round(track.y);
    const near = besideOf.get(track)!.map(({ y }) => y).filter((y) => Math.abs(y - track.y) < ALMOST && within(track, y) === y);
    if (near.length) track.y = near.reduce((a, b) => (Math.abs(b - track.y) < Math.abs(a - track.y) ? b : a));
  }
  return new Map([...trackOf].map(([spot, { y }]) => [spot, y]));
}

// Between two columns, the lines with the same ends share one upright. Which one stands further left decides whether they
// cross: the one that is in the way of the fewest others goes first.
type Upright = { from: Spot[]; to: Spot[]; top: number; bottom: number };

function uprightsOf(column: Spot[], y: Map<Spot, number>) {
  const same = Map.groupBy(column.filter(({ after }) => after.length), ({ after }) => after.map(({ id }) => id).toSorted().join("\n"));
  const all = [...same.values()].map((from): Upright => {
    const to = from[0]!.after;
    const ends = [...from, ...to].map((spot) => y.get(spot)!);
    return { from, to, top: Math.min(...ends), bottom: Math.max(...ends) };
  });
  const straight = all.filter(({ top, bottom }) => top === bottom);
  let rest = all.filter((upright) => !straight.includes(upright));
  const inside = ({ top, bottom }: Upright, spot: Spot) => y.get(spot)! >= top && y.get(spot)! <= bottom;
  const cost = (left: Upright, right: Upright) =>
    right.from.filter((spot) => inside(left, spot)).length + left.to.filter((spot) => !right.to.includes(spot) && inside(right, spot)).length;
  const row: Upright[] = [];
  while (rest.length) {
    const costs = rest.map((left) => rest.reduce((sum, right) => sum + (left === right ? 0 : cost(left, right)), 0));
    const next = rest[costs.indexOf(Math.min(...costs))]!;
    row.push(next);
    rest = rest.filter((upright) => upright !== next);
  }
  return { straight, row };
}

// A line of points with round corners.
function draw(points: Point[]) {
  return points
    .map(([x, y], index) => {
      const [before, after] = [points[index - 1], points[index + 1]];
      if (!before) return `M${x} ${y}`;
      if (!after) return `L${x} ${y}`;
      const near = ([toX, toY]: Point) => {
        const length = Math.abs(toX - x) + Math.abs(toY - y);
        const part = Math.min(TURN, length / 2) / length;
        return `${x + (toX - x) * part} ${y + (toY - y) * part}`;
      };
      return `L${near(before)}Q${x} ${y} ${near(after)}`;
    })
    .join("");
}

// Each loop has a height of its own, the shortest one nearest to the nodes. It leaves and arrives at the top of a node, or
// at its side when another node is above it.
function loopsOf(lines: Line[], boxes: Map<string, Box>, top: number, turned: boolean): Loop[] {
  const spanOf = ({ from, to }: Line) => Math.abs(boxes.get(from)!.x - boxes.get(to)!.x);
  const isTop = (box: Box) => ![...boxes.values()].some(({ x, y }) => x === box.x && y < box.y);
  return lines
    .toSorted((a, b) => spanOf(a) - spanOf(b))
    .map(({ from, to, label }, index) => {
      const [start, end] = [boxes.get(from)!, boxes.get(to)!];
      const y = turned ? top - (index + 1) * TRACK : top - (index + 1) * RETURN + LABEL / 2;
      const right = start.x + start.width;
      const out: Point[] = isTop(start) ? [[right - INSET, start.y], [right - INSET, y]] : [[right, start.y + INSET], [right + ASIDE, start.y + INSET], [right + ASIDE, y]];
      const back: Point[] = isTop(end) ? [[end.x + INSET, y], [end.x + INSET, end.y]] : [[end.x - ASIDE, y], [end.x - ASIDE, end.y + INSET], [end.x, end.y + INSET]];
      const [x1, x2] = [out.at(-1)![0], back[0]![0]];
      const points = [...out, ...back].map(([x, y]): Point => (turned ? [y, x] : [x, y]));
      const [headX, headY] = points.at(-1)!;
      return {
        from, to, label, y,
        d: draw(points),
        head: `M${headX} ${headY}${isTop(end) === turned ? "l-8 -5v10z" : "l-5 -8h10z"}`,
        x: (x1 + x2) / 2,
        width: Math.abs(x1 - x2) - 4 * TURN,
      };
    });
}

function place(columns: Spot[][], returns: Line[], shape: Shape) {
  const { turned } = shape;
  const flat = new Map<string, Box>();
  const middles = heightsOf(columns, shape);
  const nodes = columns.flat().filter(({ lane }) => !lane);
  // A lane can be the highest or the lowest of all.
  const edges = columns.flat().flatMap((spot) => [middles.get(spot)! - acrossOf(spot, shape) / 2, middles.get(spot)! + acrossOf(spot, shape) / 2]);
  const highest = Math.min(...edges);
  const top = AROUND + returns.length * (turned ? TRACK : RETURN);
  const y = new Map([...middles].map(([spot, middle]) => [spot, middle - highest + top]));
  const at = (x: number, y: number): Point => (turned ? [y, x] : [x, y]);

  const paths: string[] = [];
  const line = (points: Point[]) => paths.push(draw(points.map(([x, y]) => at(x, y))));
  let left = AROUND;
  let end = 0;
  for (const column of columns) {
    const along = alongOf(column, shape);
    for (const spot of column) {
      const across = acrossOf(spot, shape);
      if (!spot.lane) flat.set(spot.id, { x: left, y: y.get(spot)! - across / 2, width: along, height: across });
    }
    const right = left + along;
    end = right;
    const { straight, row } = uprightsOf(column, y);
    const gap = Math.max(GAP, 2 * HEAD + (row.length - 1) * STEP);
    const start = (spot: Spot) => (spot.lane ? left : right);
    for (const { from, to } of straight) line([[start(from[0]!), y.get(from[0]!)!], [right + gap, y.get(to[0]!)!]]);
    for (const [index, { from, to }] of row.entries()) {
      const x = right + (gap - (row.length - 1) * STEP) / 2 + index * STEP;
      for (const source of from) {
        for (const goal of to) {
          const [begin, end] = [y.get(source)!, y.get(goal)!];
          line(begin === end ? [[start(source), begin], [right + gap, end]] : [[start(source), begin], [x, begin], [x, end], [right + gap, end]]);
        }
      }
    }
    left = right + gap;
  }
  const boxes = new Map([...flat].map(([id, box]) => [id, turned ? { x: box.y, y: box.x, width: box.height, height: box.width } : box]));
  const heads = nodes
    .filter(({ before }) => before.length)
    .map(({ id }) => {
      const { x, y, width, height } = boxes.get(id)!;
      return turned ? `M${x + width / 2} ${y}l-4 -6h8z` : `M${x} ${y + height / 2}l-6 -4v8z`;
    })
    .join("");
  const [width, height] = at(end + AROUND, Math.max(...edges) - highest + top + AROUND);
  return { boxes, path: paths.join(""), heads, loops: loopsOf(returns, flat, top, turned), width, height };
}

// `narrow` is the width of a window that is too narrow to go from left to right.
export function layout(items: Item[], all: Line[], narrow: number | null) {
  if (!items.length) return { boxes: new Map<string, Box>(), path: "", heads: "", loops: [], width: 0, height: 0 };
  const lines = all.filter(({ kind }) => kind !== "loop");
  const returns = all.filter(({ kind }) => kind === "loop");
  const found = columnsOf(items, lines);
  const columns = withoutCrossings(found) ?? nearlyBest(found);
  if (narrow === null) return place(columns, returns, { along: WIDTH, across: HEIGHT, space: SPACE, turned: false });
  const fitted = (across: number) =>
    place(columns, returns, { across, turned: true, ...(across > SLIM ? { along: HEIGHT, space: SPACE } : { along: SLIM_HEIGHT, space: SLIM_SPACE }) });
  // The widest nodes that fit. If not even the slimmest do, the window shows a part of the graph.
  const [widest, ...slimmer] = WIDTHS;
  return slimmer.reduce((best, across) => (best.width > narrow ? fitted(across) : best), fitted(widest!));
}
