import { describeKinds, kinds } from "../kinds";
import type { DependencyGraph } from "../spec";
import { canvas, label, labelSize, rect, type Drawing } from "../svg";
import { round, wrap } from "../text";

const boxWidth = 176;
const columnGap = 44;
const rowGap = 22;
const passHeight = 14;
const margin = 10;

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
    svg: canvas(size, spec.claim, describedBy, lines.join("") + boxes.join("")),
    key: describeKinds(spec.nodes.map((node) => node.kind)),
    description: spec.nodes.map((node) => {
      const waits = spec.edges.filter(([, to]) => to === node.id).map(([from]) => `${from} (${names.get(from)})`);
      return `${node.id}, ${node.label}, ${kinds[node.kind].label}: ${waits.length ? `waits for ${waits.join(", ")}` : "waits for nothing"}.`;
    }),
  };
};
