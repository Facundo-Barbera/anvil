import { describeKinds, kinds } from "../kinds";
import type { DependencyGraph } from "../spec";
import { canvas, label, labelSize, narrowLabelSize, rect, type Drawing } from "../svg";
import { round, wrap } from "../text";

const boxWidth = 176;
const columnGap = 44;
const rowGap = 22;
const passHeight = 14;
const margin = 10;

// The drawing for a phone, which is as wide as its screen. Two boxes are side by side only when no line has to pass next to
// them, which leaves each one this wide. The rest is the room for the lines between two rows and next to the boxes.
const narrowWidth = 320;
const mostBeside = 2;
const leastBox = 150;
const turnGap = 40;
const besideGap = 12;
const laneWidth = 8;
const edge = 2;

type Slot = { id: string; before: string[]; after: string[]; real: boolean };

const findLayers = (spec: DependencyGraph) => {
  const layers = new Map(spec.nodes.map((node) => [node.id, 0]));
  for (let pass = 0; pass < spec.nodes.length; pass++) {
    for (const [from, to] of spec.edges) layers.set(to, Math.max(layers.get(to)!, layers.get(from)! + 1));
  }
  for (const { id } of spec.nodes) {
    const targets = spec.edges.filter(([from]) => from === id).map(([, to]) => layers.get(to)!);
    if (targets.length && !spec.edges.some(([, to]) => to === id)) layers.set(id, Math.min(...targets) - 1);
  }
  return layers;
};

const countCrossings = (columns: Slot[][]) => {
  let total = 0;
  for (let index = 1; index < columns.length; index++) {
    const lines = columns[index].flatMap((slot, to) =>
      slot.before.map((id) => [columns[index - 1].findIndex((other) => other.id === id), to]),
    );
    for (let a = 0; a < lines.length; a++) {
      for (let b = a + 1; b < lines.length; b++) {
        if ((lines[a][0] - lines[b][0]) * (lines[a][1] - lines[b][1]) < 0) total++;
      }
    }
  }
  return total;
};

const sortBy = (column: Slot[], neighbors: Slot[], side: "before" | "after") => {
  const rank = column.map((slot, index) => {
    const places = slot[side].map((id) => neighbors.findIndex((other) => other.id === id));
    const mean = places.length
      ? (places.reduce((sum, place) => sum + place + 0.5, 0) / places.length / neighbors.length)
      : (index + 0.5) / column.length;
    return { slot, index, mean };
  });
  return rank.sort((a, b) => a.mean - b.mean || a.index - b.index).map(({ slot }) => slot);
};

const orderColumns = (initial: Slot[][]) => {
  let columns = initial;
  let best = initial;
  let fewest = countCrossings(initial);
  for (let sweep = 0; sweep < 8 && fewest > 0; sweep++) {
    columns = [...columns];
    if (sweep % 2 === 0) {
      for (let index = 1; index < columns.length; index++) columns[index] = sortBy(columns[index], columns[index - 1], "before");
    } else {
      for (let index = columns.length - 2; index >= 0; index--) columns[index] = sortBy(columns[index], columns[index + 1], "after");
    }
    const crossings = countCrossings(columns);
    if (crossings < fewest) {
      best = columns;
      fewest = crossings;
    }
  }
  return best;
};

const joinSlots = (from: Slot, to: Slot) => {
  if (from.after.includes(to.id)) return;
  from.after.push(to.id);
  to.before.push(from.id);
};

// What comes after the last row goes first, so that a branch stays together.
const findRows = (spec: DependencyGraph, most: number) => {
  const rows = new Map<string, number>();
  for (let row = 0; rows.size < spec.nodes.length; row++) {
    const ready = spec.nodes
      .filter(({ id }) => !rows.has(id))
      .map(({ id }) => ({ id, last: Math.max(-1, ...spec.edges.filter(([, to]) => to === id).map(([from]) => rows.get(from) ?? Infinity)) }))
      .filter(({ last }) => last < row)
      .sort((a, b) => b.last - a.last);
    for (const { id } of ready.slice(0, most)) rows.set(id, row);
  }
  return rows;
};

// Lines that pass a row share a lane there when they leave the same box, or end at the same one.
const findNarrowRows = (spec: DependencyGraph, most: number) => {
  const rows = findRows(spec, most);
  const slots = new Map<string, Slot>(spec.nodes.map(({ id }) => [id, { id, before: [], after: [], real: true }]));
  const lined: Slot[][] = Array.from({ length: Math.max(...rows.values()) + 1 }, () => []);
  for (const { id } of spec.nodes) lined[rows.get(id)!].push(slots.get(id)!);
  const long = spec.edges.filter(([from, to]) => rows.get(to)! - rows.get(from)! > 1);
  for (const [from, to] of spec.edges) {
    const leaving = long.filter(([other]) => other === from).length;
    const ending = long.filter(([, other]) => other === to).length;
    const lane = leaving >= ending ? `${from}>` : `>${to}`;
    let last = slots.get(from)!;
    for (let row = rows.get(from)! + 1; row < rows.get(to)!; row++) {
      const id = `${lane}:${row}`;
      if (!slots.has(id)) {
        slots.set(id, { id, before: [], after: [], real: false });
        lined[row].push(slots.get(id)!);
      }
      joinSlots(last, slots.get(id)!);
      last = slots.get(id)!;
    }
    joinSlots(last, slots.get(to)!);
  }
  return { rows: orderColumns(lined), slots };
};

// The boxes of a row take all the width that its lanes leave.
const findBoxWidth = (row: Slot[]) => {
  const boxes = row.filter(({ real }) => real).length;
  return (narrowWidth - 2 * edge - (row.length - boxes) * laneWidth - (row.length - 1) * besideGap) / boxes;
};

const drawNarrow = (spec: DependencyGraph, describedBy: string) => {
  const beside = findNarrowRows(spec, mostBeside);
  const { rows, slots } = beside.rows.some((row) => findBoxWidth(row) < leastBox) ? findNarrowRows(spec, 1) : beside;
  const nodes = new Map(spec.nodes.map((node) => [node.id, node]));
  const places = new Map<string, { middle: number; top: number; bottom: number }>();
  const boxes: string[] = [];
  let top = edge;
  for (const row of rows) {
    const width = findBoxWidth(row);
    const labels = new Map(row.filter(({ real }) => real).map(({ id }) => [id, wrap(nodes.get(id)!.label, width - 20, narrowLabelSize)]));
    const height = 38 + 20 * Math.max(...[...labels.values()].map((lines) => lines.length));
    let x = edge;
    for (const { id, real } of row) {
      const w = real ? width : laneWidth;
      places.set(id, { middle: x + w / 2, top, bottom: top + height });
      if (real) {
        const { kind } = nodes.get(id)!;
        const text = labels.get(id)!.map((line, index) => label(line, x + 10, top + 44 + index * 20, "strong"));
        boxes.push(`<g data-kind="${kind}">${rect({ x, y: top, w, h: height }, kinds[kind].style)}${label(`${id}: ${kinds[kind].label}`, x + 10, top + 22, "small")}${text.join("")}</g>`);
      }
      x += w + besideGap;
    }
    top += height + turnGap;
  }

  const lines = [...slots.values()].flatMap(({ id, after, real }) => {
    const from = places.get(id)!;
    const passed = real ? [] : [`<path d="M${round(from.middle)} ${round(from.top)}V${round(from.bottom)}" class="line"/>`];
    return [
      ...passed,
      ...after.map((next) => {
        const to = places.get(next)!;
        const bend = (from.bottom + to.top) / 2;
        const path = `M${round(from.middle)} ${round(from.bottom)}C${round(from.middle)} ${round(bend)} ${round(to.middle)} ${round(bend)} ${round(to.middle)} ${round(to.top)}`;
        return `<path d="${path}" class="line"${slots.get(next)!.real ? ' marker-end="url(#arrow)"' : ""}/>`;
      }),
    ];
  });
  return canvas({ x: 0, y: 0, w: narrowWidth, h: top - turnGap + edge }, spec.claim, describedBy, lines.join("") + boxes.join(""), "narrow");
};

// It is drawn twice, from left to right and from top to bottom, and the styles show the one for the screen.
export const drawDependencyGraph = (spec: DependencyGraph, describedBy: string): Drawing => {
  const layers = findLayers(spec);
  const slots = new Map<string, Slot>(spec.nodes.map(({ id }) => [id, { id, before: [], after: [], real: true }]));
  const columns: Slot[][] = Array.from({ length: Math.max(...layers.values()) + 1 }, () => []);
  for (const { id } of spec.nodes) columns[layers.get(id)!].push(slots.get(id)!);

  const chains = spec.edges.map(([from, to], index) => {
    const chain = [from];
    for (let layer = layers.get(from)! + 1; layer < layers.get(to)!; layer++) {
      const slot = { id: `${index}:${layer}`, before: [], after: [], real: false };
      slots.set(slot.id, slot);
      columns[layer].push(slot);
      chain.push(slot.id);
    }
    chain.push(to);
    for (let step = 1; step < chain.length; step++) {
      slots.get(chain[step - 1])!.after.push(chain[step]);
      slots.get(chain[step])!.before.push(chain[step - 1]);
    }
    return chain;
  });

  const labels = new Map(spec.nodes.map((node) => [node.id, wrap(node.label, boxWidth - 20, labelSize)]));
  const boxHeight = 34 + 17 * Math.max(...[...labels.values()].map((lines) => lines.length));
  const slotHeight = (slot: Slot) => (slot.real ? boxHeight : passHeight);
  const columnHeight = (column: Slot[]) => column.reduce((sum, slot) => sum + slotHeight(slot) + rowGap, -rowGap);

  const ordered = orderColumns(columns);
  const height = Math.max(...ordered.map(columnHeight));
  const places = new Map<string, { x: number; y: number; middle: number }>();
  ordered.forEach((column, index) => {
    let y = margin + (height - columnHeight(column)) / 2;
    for (const slot of column) {
      places.set(slot.id, { x: margin + index * (boxWidth + columnGap), y, middle: y + slotHeight(slot) / 2 });
      y += slotHeight(slot) + rowGap;
    }
  });

  const lines = chains.map((chain) => {
    const start = places.get(chain[0])!;
    let path = `M${round(start.x + boxWidth)} ${round(start.middle)}`;
    chain.slice(1).forEach((id, index) => {
      const from = places.get(chain[index])!;
      const to = places.get(id)!;
      const bend = to.x - columnGap / 2;
      path +=
        from.middle === to.middle
          ? `H${round(to.x)}`
          : `C${round(bend)} ${round(from.middle)} ${round(bend)} ${round(to.middle)} ${round(to.x)} ${round(to.middle)}`;
      if (!slots.get(id)!.real) path += `H${round(to.x + boxWidth)}`;
    });
    return `<path d="${path}" class="line" marker-end="url(#arrow)"/>`;
  });

  const boxes = spec.nodes.map((node) => {
    const { x, y } = places.get(node.id)!;
    const kind = kinds[node.kind];
    const text = labels.get(node.id)!.map((line, index) => label(line, x + 10, y + 38 + index * 17, "strong"));
    return `<g data-kind="${node.kind}">${rect({ x, y, w: boxWidth, h: boxHeight }, kind.style)}${label(`${node.id}: ${kind.label}`, x + 10, y + 20, "small")}${text.join("")}</g>`;
  });

  const names = new Map(spec.nodes.map((node) => [node.id, node.label]));
  const size = { x: 0, y: 0, w: columns.length * (boxWidth + columnGap) - columnGap + margin * 2, h: height + margin * 2 };
  return {
    svg: canvas(size, spec.claim, describedBy, lines.join("") + boxes.join(""), "wide") + drawNarrow(spec, describedBy),
    key: describeKinds(spec.nodes.map((node) => node.kind)),
    description: spec.nodes.map((node) => {
      const waits = spec.edges.filter(([, to]) => to === node.id).map(([from]) => `${from} (${names.get(from)})`);
      return `${node.id}, ${node.label}, ${kinds[node.kind].label}: ${waits.length ? `waits for ${waits.join(", ")}` : "waits for nothing"}.`;
    }),
  };
};
