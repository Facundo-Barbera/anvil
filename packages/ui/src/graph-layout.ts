// Places the nodes of a graph from top to bottom. What can run at the same time stands side by side where that fits, and
// one below the other where it does not: there the lines come in from the left and leave to the right. So a graph is never
// wider than its place, however many steps it has, and the page scrolls in one direction only.

export type Line = { from: string; to: string };
type Leaf = { id: string; name: string };
export type Box = { x: number; y: number; width: number; height: number };
type Point = [x: number, y: number];

// A row, a column or anything else: blocks joined by lines. A leaf has no blocks.
type Block = { id: string; blocks?: Block[]; lines: Line[]; row?: boolean };

const MIN = 160;
const MAX = 320;
const SPACE = 12;
const GAP = 28;
const FAN = 14;
const STEP = 8;
const RAIL = 20;
const TURN = 8;
// How wide a letter of JetBrains Mono is at 14 px, and what a node needs around its name.
const LETTER = 8.4;
const AROUND = 46;
const NARROW = 230;

const START = "^";
const END = "$";

export const isNarrow = ({ width }: Box) => width < NARROW;

// All letters are equally wide, so the height of a name is known before it is drawn.
function rowsOf(name: string, width: number) {
  const room = Math.floor((width - AROUND) / LETTER);
  let [rows, used] = [1, 0];
  for (const word of name.split(" ")) {
    if (used && used + 1 + word.length > room) [rows, used] = [rows + 1, 0];
    used += word.length + (used ? 1 : 0);
    if (used > room) [rows, used] = [rows + Math.ceil(used / room) - 1, used % room || room];
  }
  return Math.min(rows, 3);
}

// Blocks with the same neighbours become a row, and blocks that only have each other a column, until nothing changes.
function fold(leaves: Leaf[], lines: Line[]): Block {
  let blocks: Block[] = leaves.map(({ id }) => ({ id, lines: [] }));
  let links = lines;
  const sidesOf = (id: string) => [
    links.filter(({ to }) => to === id).map(({ from }) => from),
    links.filter(({ from }) => from === id).map(({ to }) => to),
  ];
  // The new block has the id of its first one.
  const join = (parts: Block[], block: Omit<Block, "id">) => {
    const { id } = parts[0]!;
    const gone = new Set(parts.map((part) => part.id));
    const renamed = links.map(({ from, to }) => ({ from: gone.has(from) ? id : from, to: gone.has(to) ? id : to })).filter(({ from, to }) => from !== to);
    links = [...new Map(renamed.map((line) => [`${line.from} ${line.to}`, line])).values()];
    blocks = blocks.flatMap((other) => (other.id === id ? [{ id, ...block }] : gone.has(other.id) ? [] : [other]));
  };
  for (;;) {
    const alike = [...Map.groupBy(blocks, ({ id }) => sidesOf(id).map((side) => side.toSorted().join(" ")).join(" | ")).values()].find((group) => group.length > 1);
    if (alike) {
      join(alike, { blocks: alike, lines: [], row: true });
      continue;
    }
    const next = links.find(({ from, to }) => sidesOf(from)[1]!.length === 1 && sidesOf(to)[0]!.length === 1);
    if (!next) break;
    const [above, below] = [next.from, next.to].map((id) => blocks.find((block) => block.id === id)!) as [Block, Block];
    const partsOf = (block: Block) => (block.blocks && !block.row ? block.blocks : [block]);
    const parts = [...partsOf(above), ...partsOf(below)];
    const inner = [above, below].flatMap((block) => (block.blocks && !block.row ? block.lines : []));
    const joint = { from: partsOf(above).at(-1)!.id, to: partsOf(below)[0]!.id };
    join([above, below], { blocks: parts, lines: [...inner, joint] });
  }
  return blocks.length === 1 ? blocks[0]! : { id: blocks[0]?.id ?? "", blocks, lines: links };
}

// Each block one layer below the last one it comes after. What ends early or skips a layer runs in a lane at the side.
// Nothing leads into the first blocks of the graph or out of its last ones, which is what `free` says.
type Sides = { in: boolean; out: boolean };
const neither: Sides = { in: false, out: false };

function layersOf({ blocks = [], lines }: Block, free = neither) {
  const depth = new Map<string, number>();
  const before = (id: string) => lines.filter(({ to }) => to === id).map(({ from }) => from);
  const depthOf = (id: string): number => {
    if (!depth.has(id)) depth.set(id, Math.max(0, ...before(id).map((other) => depthOf(other) + 1)));
    return depth.get(id)!;
  };
  const last = Math.max(0, ...blocks.map(({ id }) => depthOf(id)));
  depth.set(START, -1).set(END, last + 1);
  const all = [
    ...blocks.filter(({ id }) => !free.in && !before(id).length).map(({ id }) => ({ from: START, to: id })),
    ...lines,
    ...blocks.filter(({ id }) => !free.out && !lines.some(({ from }) => from === id)).map(({ id }) => ({ from: id, to: END })),
  ];
  const layers = Array.from({ length: last + 1 }, (_, index) => blocks.filter(({ id }) => depthOf(id) === index));
  const isFar = ({ from, to }: Line) => depth.get(to)! - depth.get(from)! > 1;
  const lanes = [...new Set(all.filter(isFar).map(({ to }) => to))];

  // Between two layers, the lines with the same beginnings share one channel.
  const gaps = Array.from({ length: last + 2 }, (_, index) => {
    const leaving = all.filter(({ from }) => depth.get(from) === index - 1);
    const goals = new Map<string, string[]>();
    const add = (goal: string, from: string) => goals.set(goal, [...(goals.get(goal) ?? []), from]);
    for (const line of leaving) add(isFar(line) ? `lane ${line.to}` : line.to, line.from);
    for (const lane of lanes) if (depth.get(lane) === index) add(lane, `lane ${lane}`);
    return [...Map.groupBy(goals, ([, from]) => from.toSorted().join(" ")).values()].map((same) => ({ from: same[0]![1], to: same.map(([to]) => to) }));
  });
  return { layers, lanes, gaps };
}

const lanesOf = (block: Block) => (block.blocks ? layersOf(block).lanes.length * RAIL : 0);

function leastOf(block: Block): number {
  if (!block.blocks) return MIN;
  const { layers } = layersOf(block);
  return Math.max(...layers.map((layer) => Math.max(...layer.map(leastOf)) + (layer.length > 1 ? 2 * RAIL : 0))) + lanesOf(block);
}

// A line of points with round corners.
function draw(points: Point[]) {
  const apart = points.filter(([x, y], index) => !index || x !== points[index - 1]![0] || y !== points[index - 1]![1]);
  const turns = apart.filter((point, index) => {
    const [before, after] = [apart[index - 1], apart[index + 1]];
    return !before || !after || !((before[0] === point[0] && point[0] === after[0]) || (before[1] === point[1] && point[1] === after[1]));
  });
  return turns
    .map(([x, y], index) => {
      const [before, after] = [turns[index - 1], turns[index + 1]];
      if (!before) return `M${x} ${y}`;
      if (!after) return `L${x} ${y}`;
      const near = ([toX, toY]: Point) => {
        const length = Math.abs(toX - x) + Math.abs(toY - y);
        const part = Math.min(TURN, length / 2) / length;
        return `${x + (toX - x) * part} ${y + (toY - y) * part}`;
      };
      return `L${near(before)} Q${x} ${y} ${near(after)}`;
    })
    .join("");
}

// Where lines reach a block. At the side of a leaf in a stack, else in the middle of its edge.
type Port = { x: number; y: number; side: boolean; leaf: boolean };
type Placed = { height: number; in: Port; out: Port };

export function layout(leaves: Leaf[], lines: Line[], width: number) {
  const names = new Map(leaves.map(({ id, name }) => [id, name]));
  const boxes = new Map<string, Box>();
  const paths: string[] = [];
  const heads: { x: number; y: number; side: boolean }[] = [];

  function place(block: Block, x: number, y: number, room: number, sides: Sides, free: Sides): Placed {
    if (!block.blocks) {
      const own = Math.min(room, MAX);
      const left = x + (room - own) / 2;
      const height = 20 + 20 * rowsOf(names.get(block.id)!, own) + (own < NARROW ? 32 : 16);
      boxes.set(block.id, { x: left, y, width: own, height });
      const port = (side: boolean, atX: number, atY: number) => ({ x: side ? atX : x + room / 2, y: side ? y + height / 2 : atY, side, leaf: true });
      return { height, in: port(sides.in, left, y), out: port(sides.out, left + own, y + height) };
    }

    const { layers, lanes, gaps } = layersOf(block, free);
    const inner = room - lanes.length * RAIL;
    const middle = x + inner / 2;
    const laneX = (lane: string) => x + inner + (lanes.indexOf(lane) + 0.5) * RAIL;
    const placed = new Map<string, Placed>();
    const railOf = new Map<number, { left: number; right: number }>();
    const levels: number[][] = [];
    const freeOf = ({ id }: Block) => ({
      in: free.in && !block.lines.some(({ to }) => to === id),
      out: free.out && !block.lines.some(({ from }) => from === id),
    });
    const single = (layer?: Block[]) => layer?.length === 1;
    let bottom = y;

    // A block with one way in needs no room above it, and one with one way out none below.
    const roomFor = (index: number) => {
      const channels = gaps[index]!.length;
      const edge = index === 0 || index === layers.length;
      if (edge && (!channels || (single(layers[index ? index - 1 : 0]) && channels === 1 && !lanes.includes(END)))) return 0;
      return (edge ? FAN : GAP) + (channels - 1) * STEP;
    };
    const gap = (index: number) => {
      const height = roomFor(index);
      const channels = gaps[index]!.length;
      levels.push(gaps[index]!.map((_, at) => bottom + (index === 0 ? 0 : index === layers.length ? height : (height - (channels - 1) * STEP) / 2) + (index === layers.length ? at - channels + 1 : at) * STEP));
      bottom += height;
    };

    gap(0);
    for (const [index, layer] of layers.entries()) {
      const least = Math.max(...layer.map(leastOf));
      const flat = layer.every(({ blocks }) => !blocks);
      const share = (inner - SPACE * (layer.length - 1)) / layer.length;
      if (single(layer)) {
        const [only] = layer as [Block];
        const own = place(only, x, bottom, inner, { in: sides.in && index === 0, out: sides.out && index === layers.length - 1 }, freeOf(only));
        placed.set(only.id, own);
        bottom += own.height;
      } else if (share >= least) {
        const each = flat ? Math.min(share, MAX) : share;
        const from = middle - (each * layer.length + SPACE * (layer.length - 1)) / 2;
        const top = bottom;
        for (const [at, child] of layer.entries()) {
          const own = place(child, from + at * (each + SPACE), top, each, neither, freeOf(child));
          placed.set(child.id, own);
          bottom = Math.max(bottom, top + own.height);
        }
      } else {
        const rails = Math.max(1, gaps[index]!.length, gaps[index + 1]!.length) * RAIL;
        const own = Math.min(inner - 2 * rails, flat ? MAX : Infinity);
        const left = middle - own / 2;
        railOf.set(index, { left: left - RAIL / 2, right: left + own + RAIL / 2 });
        for (const [at, child] of layer.entries()) {
          if (at) bottom += SPACE;
          const result = place(child, left, bottom, own, { in: true, out: true }, freeOf(child));
          placed.set(child.id, result);
          bottom += result.height;
        }
      }
      gap(index + 1);
    }

    const entry: Port = single(layers[0]) && !roomFor(0) ? placed.get(layers[0]![0]!.id)!.in : { x: middle, y, side: false, leaf: false };
    const exit: Port = single(layers.at(-1)) && !roomFor(layers.length) ? placed.get(layers.at(-1)![0]!.id)!.out : { x: middle, y: bottom, side: false, leaf: false };

    const entered = new Map<string, number>();
    for (const [index, channels] of gaps.entries()) {
      if (!roomFor(index)) continue;
      for (const [at, { from, to }] of channels.entries()) {
        const level = levels[index]![at]!;
        const shift = at * RAIL;
        const begin = (id: string): Point[] => {
          if (id === START) return [[middle, y], [middle, level]];
          if (id.startsWith("lane ")) return [[laneX(id.slice(5)), entered.get(id)!], [laneX(id.slice(5)), level]];
          const { out } = placed.get(id)!;
          const rail = railOf.get(index - 1);
          return rail ? [[out.x, out.y], [rail.right + shift, out.y], [rail.right + shift, level]] : [[out.x, out.y], [out.x, level]];
        };
        const end = (id: string): Point[] => {
          if (id === END) return [[middle, level], [middle, bottom]];
          if (id.startsWith("lane ")) {
            entered.set(id, Math.min(entered.get(id) ?? Infinity, level + TURN));
            return [[laneX(id.slice(5)), level], [laneX(id.slice(5)), level + TURN]];
          }
          const port = placed.get(id)!.in;
          const rail = railOf.get(index);
          if (port.leaf) heads.push({ x: port.x, y: port.y, side: port.side });
          return rail ? [[rail.left - shift, level], [rail.left - shift, port.y], [port.x, port.y]] : [[port.x, level], [port.x, port.y]];
        };
        for (const goal of to) for (const source of from) paths.push(draw([...begin(source), ...end(goal)]));
      }
    }
    return { height: bottom - y, in: entry, out: exit };
  }

  const { height } = leaves.length ? place(fold(leaves, lines), 0, 0, width, neither, { in: true, out: true }) : { height: 0 };
  return { boxes, heads: [...new Map(heads.map((head) => [`${head.x} ${head.y}`, head])).values()], path: [...new Set(paths)].join(""), height };
}
