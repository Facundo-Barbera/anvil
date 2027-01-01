// Places the nodes of a graph in columns from left to right: each one a column after the deepest one it comes after, and
// what can run at the same time one below the other. A line only ever goes to the next column. One that goes further has
// a lane of its own in each column between, so it stays straight and never passes behind a node. A loop goes back, so it
// has no say in any of that: it returns above all the rest.
// A row that is too wide for its window, even as small as it can be read, has slimmer nodes, if that makes it fit.
// In a narrow window the same graph is turned: its columns are rows from top to bottom. What can run at the same time stays
// side by side, in as few rows as can be read, before anything that comes after it, and loops return on the left. Only what
// this gives back is turned, so below everything is said as from left to right.

export type Line = { from: string; to: string; kind?: "flow" | "loop"; label?: string };
// `rows` is how many lines of text a node has more than the others, and `slimRows` when it is slim and its words wrap.
export type Item = { id: string; rows?: number; slimRows?: number };
// `head` is the drawing of its arrowhead, and x and y are the middle of the room for its label.
type Loop = { from: string; to: string; label?: string; d: string; head: string; x: number; y: number; width: number };
export type Box = { x: number; y: number; width: number; height: number };
type Point = [x: number, y: number];

// The text of a node is 14 px. Under this scale it would be smaller than 13 px.
export const READABLE = 13 / 14;
const WIDTH = 240;
// A slim node is at least this wide, or its words would be cut.
const SLIM = 156;
const HEIGHT = 96;
const ROW = 20;
const SPACE = 20;
// Turned, a node is as wide as the window lets it be, between these two. At most MOST are side by side, and only when each
// one is at least BESIDE wide, or its words would be cut.
const WIDEST = 360;
const SLIMMEST = 120;
const BESIDE = 124;
const MOST = 3;
// How much wider a node is that has its row for itself, while others share theirs.
const ALONE = 1.5;
const LANE = 14;
const GAP = 36;
const STEP = 10;
// Room for the head of a line, and around the whole graph.
const HEAD = 14;
const CLOSE = 2 * HEAD;
const AROUND = 12;
const TURN = 8;
// The height that each loop takes above the nodes, the one of its label, how far from a corner of a node it starts or
// ends, and how far next to a node it passes when another one is above.
const RETURN = 40;
export const LABEL = 28;
// What a loop takes next to a turned graph, how far its label begins before it, and the room around that label.
const TRACK = 14;
const BEFORE = 12;
const APART = 6;
const INSET = 20;
const ASIDE = 10;
// A line that is almost straight looks like a mistake.
const ALMOST = 20;
const STARTS = 6;
const SWEEPS = 12;

// The size of a node along the way of the lines and across it, the room between two that are side by side, and the least
// one between two columns.
type Shape = { along: number; across: number; space: number; gap: number; turned: boolean };
// `carries` is which lines go on to each spot after it, because a lane can be shared.
type Spot = { id: string; column: number; lane: boolean; alone?: boolean; rows: number; before: Spot[]; after: Spot[]; carries: Map<Spot, Line[]> };
type Edge = { d: string; lines: Line[] };

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
// More text makes a node higher, which in a turned graph is along the way.
const acrossOf = ({ lane, alone, rows }: Spot, { across, turned }: Shape) => (lane ? 0 : turned ? Math.min(WIDEST, Math.round(across * (alone ? ALONE : 1))) : across + rows * ROW);
const alongOf = (column: Spot[], { along, turned }: Shape) => along + (turned ? Math.max(...column.map(({ rows }) => rows)) * ROW : 0);
const heightOf = (spot: Spot, shape: Shape) => (spot.lane ? LANE : acrossOf(spot, shape) + shape.space);

// The column of each node: the first one after all that it comes after. With at most `most` in a column, what goes on with
// the last column comes first, so that a branch stays together.
function placesOf(items: Item[], lines: Line[], most = Infinity) {
  const places = new Map<string, number>();
  for (let column = 0; places.size < items.length; column += 1) {
    const waiting = items
      .filter(({ id }) => !places.has(id))
      .map(({ id }) => ({ id, last: Math.max(-1, ...lines.filter(({ to }) => to === id).map(({ from }) => places.get(from) ?? Infinity)) }));
    const ready = waiting.filter(({ last }) => last < column).toSorted((a, b) => b.last - a.last);
    // Only nodes that wait for each other are never ready.
    for (const { id } of ready.length ? ready.slice(0, most) : waiting.slice(0, 1)) places.set(id, column);
  }
  return places;
}

const inOrder = (columns: Spot[][]) => withoutCrossings(columns) ?? nearlyBest(columns);

// The same with whole levels: one that has more than `most` becomes several columns, as even as they can be, before the
// next level begins. They follow the order that crosses the least.
function levelsOf(items: Item[], lines: Line[], most: number) {
  const places = placesOf(items, lines);
  let first = 0;
  for (const column of inOrder(columnsOf(items, lines, places, false))) {
    const nodes = column.filter(({ lane }) => !lane);
    const parts = Math.ceil(nodes.length / most);
    for (const [index, { id }] of nodes.entries()) places.set(id, first + Math.floor((index * parts) / nodes.length));
    first += parts;
  }
  return places;
}

// In a turned graph the lines that leave the same node, or that end at the same one, share their lanes.
function columnsOf(items: Item[], lines: Line[], places: Map<string, number>, turned: boolean) {
  const spots = new Map<string, Spot>(items.map(({ id, rows = 0 }) => [id, { id, column: places.get(id)!, lane: false, rows, before: [], after: [], carries: new Map() }]));
  const columns: Spot[][] = Array.from({ length: Math.max(...places.values()) + 1 }, () => []);
  for (const spot of spots.values()) columns[spot.column]!.push(spot);
  const long = lines.filter(({ from, to }) => places.get(to)! - places.get(from)! > 1);
  const laneOf = ({ from, to }: Line) => {
    if (!turned) return `${from} ${to}`;
    const [out, into] = [long.filter((line) => line.from === from).length, long.filter((line) => line.to === to).length];
    return out >= into ? `${from} >` : `> ${to}`;
  };
  for (const line of lines) {
    let last = spots.get(line.from)!;
    const goal = spots.get(line.to)!;
    while (last.column < goal.column) {
      const column = last.column + 1;
      const id = `${laneOf(line)} ${column}`;
      let next = column === goal.column ? goal : spots.get(id);
      if (!next) {
        next = { id, column, lane: true, rows: 0, before: [], after: [], carries: new Map() };
        spots.set(id, next);
        columns[column]!.push(next);
      }
      if (!last.after.includes(next)) {
        last.after.push(next);
        next.before.push(last);
      }
      last.carries.set(next, [...(last.carries.get(next) ?? []), line]);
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

const isStacked = (columns: Spot[][]) => columns.every((column) => column.filter(({ lane }) => !lane).length === 1);

// Null when some track would have to be above and below another one.
function tracksOf(columns: Spot[][], groups: Spot[][], shape: Shape) {
  const tracks: Track[] = groups.map((spots) => ({ spots, y: 0, above: new Map(), below: new Map() }));
  const trackOf = new Map(tracks.flatMap((track) => track.spots.map((spot) => [spot, track])));
  const keep = (upper: Spot, lower: Spot) => {
    const [above, below] = [trackOf.get(upper)!, trackOf.get(lower)!];
    const apart = Math.max((heightOf(upper, shape) + heightOf(lower, shape)) / 2, above.below.get(below) ?? 0);
    above.below.set(below, apart);
    below.above.set(above, apart);
  };
  for (const column of columns) for (const [index, spot] of column.slice(1).entries()) keep(column[index]!, spot);
  // In a stacked graph a lane that begins where another one ends is further out, or the two would look like one line.
  if (shape.turned && isStacked(columns)) {
    const besideNode = (column: Spot[], isEdge: (spot: Spot) => boolean) => {
      const at = column.findIndex(({ lane }) => !lane);
      return [column.slice(0, at).filter(isEdge), column.slice(at + 1).filter(isEdge)] as const;
    };
    for (const [index, column] of columns.slice(1).entries()) {
      const ends = besideNode(columns[index]!, ({ after }) => !after.some(({ lane }) => lane));
      const begins = besideNode(column, ({ before }) => !before.some(({ lane }) => lane));
      for (const end of ends[0]) for (const begin of begins[0]) keep(begin, end);
      for (const end of ends[1]) for (const begin of begins[1]) keep(end, begin);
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

// The loops of a turned graph return on the left, so in a stacked one its lanes go around to the right.
const lanesLast = (columns: Spot[][]) =>
  columns.map((column) => {
    const at = column.findIndex(({ lane }) => !lane);
    return [...column.slice(at), ...column.slice(0, at).toReversed()];
  });

// The height of the middle of each spot. A line that is the only one at both of its ends is straight, and so is a lane.
// A turned graph with one node in each row has them all below each other, and its lanes next to them.
function heightsOf(columns: Spot[][], shape: Shape) {
  const spots = columns.flat();
  const stacked = shape.turned && isStacked(columns);
  let groups = stacked ? [spots.filter(({ lane }) => !lane), ...spots.filter(({ lane }) => lane).map((spot) => [spot])] : spots.map((spot) => [spot]);
  let placed = tracksOf(columns, groups, shape)!;
  const links = columns.flat().flatMap((from) => from.after.map((to) => ({ from, to })));
  const single = links.filter(({ from, to }) => (from.lane && to.lane) || (from.after.length === 1 && to.before.length === 1));
  for (const { from, to } of single.toSorted((a, b) => Number(b.from.lane && b.to.lane) - Number(a.from.lane && a.to.lane))) {
    const [one, other] = [from, to].map((spot) => groups.find((group) => group.includes(spot))!) as [Spot[], Spot[]];
    if (one === other) continue;
    const joined = [...groups.filter((group) => group !== one && group !== other), [...one, ...other]];
    const next = tracksOf(columns, joined, shape);
    if (next) [groups, placed] = [joined, next];
  }

  // Halfway between as high and as low as each one can be, then near the middle of what it is joined to.
  const { down, trackOf } = placed;
  const up = down.toReversed();
  // A turned graph has little room across, so there nothing goes further than the widest row needs.
  const half = (track: Track) => (shape.turned ? Math.max(...track.spots.map((spot) => heightOf(spot, shape))) / 2 : 0);
  const top = new Map<Track, number>();
  for (const track of down) top.set(track, Math.max(half(track), ...[...track.above].map(([other, apart]) => top.get(other)! + apart)));
  const bottom = new Map<Track, number>();
  const last = Math.max(...down.map((track) => top.get(track)! + half(track)));
  for (const track of up) bottom.set(track, Math.min(last - half(track), ...[...track.below].map(([other, apart]) => bottom.get(other)! - apart)));
  for (const track of down) track.y = (top.get(track)! + bottom.get(track)!) / 2;

  const besideOf = new Map(
    down.map((track) => [track, track.spots.flatMap(({ before, after }) => [...before, ...after].map((spot) => trackOf.get(spot)!)).filter((other) => other !== track)]),
  );
  const [lowest, highest] = shape.turned ? [top, bottom] : [new Map<Track, number>(), new Map<Track, number>()];
  const within = (track: Track, y: number) =>
    Math.min(Math.max(y, lowest.get(track) ?? -Infinity, ...[...track.above].map(([other, apart]) => other.y + apart)), highest.get(track) ?? Infinity, ...[...track.below].map(([other, apart]) => other.y - apart));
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
// at its side when another node is above it. `labels` is where a turned graph has room for the label of each one.
function loopsOf(lines: Line[], boxes: Map<string, Box>, top: number, turned: boolean, labels: Map<Line, Label>): Loop[] {
  const spanOf = ({ from, to }: Line) => Math.abs(boxes.get(from)!.x - boxes.get(to)!.x);
  const isTop = (box: Box) => ![...boxes.values()].some(({ x, y }) => x === box.x && y < box.y);
  return lines
    .toSorted((a, b) => spanOf(a) - spanOf(b))
    .map((line, index) => {
      const { from, to, label } = line;
      const [start, end] = [boxes.get(from)!, boxes.get(to)!];
      const y = turned ? top - (index + 1) * TRACK : top - (index + 1) * RETURN + LABEL / 2;
      const right = start.x + start.width;
      const out: Point[] = isTop(start) ? [[right - INSET, start.y], [right - INSET, y]] : [[right, start.y + INSET], [right + ASIDE, start.y + INSET], [right + ASIDE, y]];
      const back: Point[] = isTop(end) ? [[end.x + INSET, y], [end.x + INSET, end.y]] : [[end.x - ASIDE, y], [end.x - ASIDE, end.y + INSET], [end.x, end.y + INSET]];
      const [x1, x2] = [out.at(-1)![0], back[0]![0]];
      const points = [...out, ...back].map(([x, y]): Point => (turned ? [y, x] : [x, y]));
      const [headX, headY] = points.at(-1)!;
      const drawn = { from, to, label, d: draw(points), head: `M${headX} ${headY}${isTop(end) === turned ? "l-8 -5v10z" : "l-5 -8h10z"}` };
      const own = labels.get(line);
      if (!own) return { ...drawn, x: (x1 + x2) / 2, y, width: Math.abs(x1 - x2) - 4 * TURN };
      const width = own.end - (y - BEFORE);
      return { ...drawn, x: y - BEFORE + width / 2, y: own.at, width };
    });
}

// Where the label of a loop is in a turned graph: the column it comes after, its middle along the way, and where its room
// ends across it, which is before the first line there.
type Label = { column: number; at: number; end: number };

// Each label goes on its loop, after the column that leaves it the most room, and not over a shorter loop if it can.
function labelsOf(columns: Spot[][], returns: Line[], y: Map<Spot, number>, limit: number) {
  const places = new Map(columns.flatMap((column, index) => column.map(({ id }) => [id, index])));
  const spans = returns
    .map((line) => ({ line, first: places.get(line.to)!, last: Math.max(places.get(line.to)!, places.get(line.from)! - 1) }))
    .toSorted((a, b) => a.last - a.first - (b.last - b.first));
  const free = columns.map((column) => Math.min(limit, ...column.filter(({ after }) => after.length).map((spot) => y.get(spot)!)) - APART);
  return new Map(
    spans.map(({ line, first, last }, index): [Line, Label] => {
      const crossed = (column: number) => spans.slice(0, index).some((other) => column >= other.first && column <= other.last);
      const all = columns.map((_, column) => column).slice(first, last + 1);
      const column = all.toSorted((a, b) => Number(crossed(a)) - Number(crossed(b)) || free[b]! - free[a]! || b - a)[0]!;
      return [line, { column, at: 0, end: free[column]! }];
    }),
  );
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
  const bottom = Math.max(...edges) - highest + top;
  const at = (x: number, y: number): Point => (turned ? [y, x] : [x, y]);

  const labels = turned ? labelsOf(columns, returns, y, bottom) : new Map<Line, Label>();
  const paths: Edge[] = [];
  const line = (source: Spot, goal: Spot, points: Point[]) => paths.push({ d: draw(points.map(([x, y]) => at(x, y))), lines: source.carries.get(goal)! });
  let left = AROUND;
  let end = 0;
  for (const [index, column] of columns.entries()) {
    const along = alongOf(column, shape);
    for (const spot of column) {
      const across = acrossOf(spot, shape);
      if (!spot.lane) flat.set(spot.id, { x: left, y: y.get(spot)! - across / 2, width: along, height: across });
    }
    // The labels are right below the nodes, past the loops that leave there, and the lines turn after them.
    const own = [...labels.values()].filter((label) => label.column === index);
    for (const [place, label] of own.entries()) label.at = left + along + ASIDE + APART + place * (LABEL + APART) + LABEL / 2;
    const right = left + along + own.length * (LABEL + APART);
    end = right;
    const { straight, row } = uprightsOf(column, y);
    const gap = Math.max(shape.gap, 2 * HEAD + (row.length - 1) * STEP);
    const start = (spot: Spot) => (spot.lane ? left : left + along);
    for (const { from, to } of straight) line(from[0]!, to[0]!, [[start(from[0]!), y.get(from[0]!)!], [right + gap, y.get(to[0]!)!]]);
    for (const [index, { from, to }] of row.entries()) {
      const x = right + (gap - (row.length - 1) * STEP) / 2 + index * STEP;
      for (const source of from) {
        for (const goal of to) {
          const [begin, end] = [y.get(source)!, y.get(goal)!];
          line(source, goal, begin === end ? [[start(source), begin], [right + gap, end]] : [[start(source), begin], [x, begin], [x, end], [right + gap, end]]);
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
      return { id, d: turned ? `M${x + width / 2} ${y}l-5 -8h10z` : `M${x} ${y + height / 2}l-8 -5v10z` };
    });
  const [width, height] = at(end + AROUND, bottom + AROUND);
  return { boxes, edges: paths, heads, loops: loopsOf(returns, flat, top, turned, labels), width, height };
}

// From left to right with nodes of their full size, unless only slimmer ones let all of it be read at once.
function acrossWindow(items: Item[], lines: Line[], returns: Line[], room: Room) {
  const placed = (along: number, slim: boolean) => {
    const sized = slim ? items.map(({ id, slimRows }) => ({ id, rows: slimRows })) : items;
    const columns = inOrder(columnsOf(sized, lines, placesOf(sized, lines), false));
    return { ...place(columns, returns, { along, across: HEIGHT, space: SPACE, gap: slim ? CLOSE : GAP, turned: false }), slim };
  };
  const fits = ({ width, height }: { width: number; height: number }) => width * READABLE <= room.width && height * READABLE <= room.height;
  const full = placed(WIDTH, false);
  if (fits(full)) return full;
  let [least, limit] = [SLIM, WIDTH + 1];
  let best = placed(least, true);
  if (!fits(best)) return full;
  while (limit - least > 1) {
    const along = Math.floor((least + limit) / 2);
    const next = placed(along, true);
    if (fits(next)) [best, least] = [next, along];
    else limit = along;
  }
  return best;
}

// The most that a window has room for.
type Room = { width: number; height: number };

// A window that is `narrow` is too narrow to go from left to right.
export function layout(items: Item[], all: Line[], room: Room, narrow: boolean) {
  if (!items.length) return { boxes: new Map<string, Box>(), edges: [], heads: [], loops: [], width: 0, height: 0, slim: false };
  const lines = all.filter(({ kind }) => kind !== "loop");
  const returns = all.filter(({ kind }) => kind === "loop");
  if (!narrow) return acrossWindow(items, lines, returns, room);
  const turned = items.map(({ id, slimRows }) => ({ id, rows: slimRows }));
  // As many side by side as fit, and then as wide as they can be. Whole levels come first, unless keeping each branch
  // together crosses less. If not even one fits, the window shows a part of the graph.
  for (let most = MOST; ; most -= 1) {
    const ways = [levelsOf(turned, lines, most), placesOf(turned, lines, most)]
      .map((places) => inOrder(columnsOf(turned, lines, places, true)))
      .map((ordered) => (returns.length && isStacked(ordered) ? lanesLast(ordered) : ordered))
      .toSorted((a, b) => crossingsOf(a) - crossingsOf(b));
    for (const columns of ways) {
      if (!isStacked(columns)) for (const column of columns) if (column.length === 1) column[0]!.alone = true;
      const fitted = (across: number) => place(columns, returns, { along: HEIGHT, across, space: SPACE, gap: GAP, turned: true });
      let [least, limit] = [most > 1 ? BESIDE : SLIMMEST, WIDEST + 1];
      let best = fitted(least);
      if (best.width > room.width && most > 1) continue;
      while (limit - least > 1) {
        const across = Math.floor((least + limit) / 2);
        const next = fitted(across);
        if (next.width <= room.width) [best, least] = [next, across];
        else limit = across;
      }
      return { ...best, slim: true };
    }
  }
}
