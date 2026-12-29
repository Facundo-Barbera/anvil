import { describeKinds, kinds } from "../kinds";
import { findGroupBounds } from "../groups";
import type { Architecture } from "../spec";
import tokens from "@anvil/ui/brand/tokens.json";
import { canvas, label, labelSize, rect, smallSize, type Drawing, type Rect } from "../svg";
import { round, textWidth, wrap } from "../text";

const boxWidth = 176;
const trackGap = 10;
const groupPadding = 12;
const groupTitle = 20;

type Point = [number, number];
type Side = "left" | "right" | "top" | "bottom";
type Node = Architecture["nodes"][number];
type Route = { from: Node; to: Node; exit: Side; enter: Side; channels: number[]; gutter?: number };

const planRoute = (from: Node, to: Node, taken: Set<string>): Route => {
  const clear = (fromCol: number, toCol: number, row: number) => {
    for (let col = Math.min(fromCol, toCol) + 1; col < Math.max(fromCol, toCol); col++) {
      if (taken.has(`${col},${row}`)) return false;
    }
    return true;
  };
  if (from.col === to.col) {
    const down = to.row > from.row;
    for (let row = Math.min(from.row, to.row) + 1; row < Math.max(from.row, to.row); row++) {
      if (taken.has(`${from.col},${row}`)) return { from, to, exit: "right", enter: "right", channels: [from.col + 1] };
    }
    return { from, to, exit: down ? "bottom" : "top", enter: down ? "top" : "bottom", channels: [], gutter: down ? from.row + 1 : from.row };
  }
  const forward = to.col > from.col;
  const near = forward ? from.col + 1 : from.col;
  const far = forward ? to.col : to.col + 1;
  const sides = { exit: forward ? "right" : "left", enter: forward ? "left" : "right" } as const;
  if (near === far || clear(from.col, to.col, to.row)) return { from, to, ...sides, channels: [near] };
  if (from.row !== to.row && clear(from.col, to.col, from.row)) return { from, to, ...sides, channels: [far] };
  return { from, to, ...sides, channels: [near, far], gutter: to.row >= from.row ? Math.max(to.row, from.row + 1) : to.row + 1 };
};

const placePorts = (routes: Route[], nodes: Node[], boxHeight: number) => {
  const ports = routes.map(() => ({ exit: 0, enter: 0 }));
  const findCorridor = (node: Node, side: Side) => {
    if (side === "left" || side === "right") {
      const before = nodes.filter((other) => other.row === node.row && (side === "left" ? other.col < node.col : other.col <= node.col));
      return `row ${node.row} ${before.length}`;
    }
    const before = nodes.filter((other) => other.col === node.col && (side === "top" ? other.row < node.row : other.row <= node.row));
    return `column ${node.col} ${before.length}`;
  };
  const corridors = new Map<string, { index: number; ends: ("exit" | "enter")[]; other: number }[]>();
  const add = (corridor: string, index: number, ends: ("exit" | "enter")[], other: number) =>
    corridors.set(corridor, [...(corridors.get(corridor) ?? []), { index, ends, other }]);
  routes.forEach(({ from, to, exit, enter }, index) => {
    const start = findCorridor(from, exit);
    const end = findCorridor(to, enter);
    const across = start.startsWith("row");
    if (start === end) {
      add(start, index, ["exit", "enter"], across ? from.row : from.col);
    } else {
      add(start, index, ["exit"], across ? to.row : to.col);
      add(end, index, ["enter"], across ? from.row : from.col);
    }
  });
  for (const [name, list] of corridors) {
    list.sort((a, b) => a.other - b.other || a.index - b.index);
    const straight = list.findIndex((item) => item.ends.length === 2);
    const center = straight === -1 ? (list.length - 1) / 2 : straight;
    const reach = name.startsWith("row") ? boxHeight / 2 - 8 : boxWidth / 2 - 14;
    const step = Math.min(14, reach / Math.max(1, center, list.length - 1 - center));
    list.forEach((item, position) => {
      for (const end of item.ends) ports[item.index][end] = (position - center) * step;
    });
  }
  return ports;
};

const assignTracks = (keys: number[][]) => {
  const counts = new Map<number, number>();
  const tracks = keys.map((list) =>
    list.map((key) => {
      const track = counts.get(key) ?? 0;
      counts.set(key, track + 1);
      return track;
    }),
  );
  return {
    most: Math.max(0, ...counts.values()),
    offset: (edge: number, position: number) => {
      const count = counts.get(keys[edge][position]) ?? 1;
      return ((tracks[edge][position] ?? 0) - (count - 1) / 2) * trackGap;
    },
  };
};

const simplify = (points: Point[]) => {
  const distinct = points.filter((point, index) => index === 0 || point[0] !== points[index - 1][0] || point[1] !== points[index - 1][1]);
  return distinct.filter((point, index) => {
    const before = distinct[index - 1];
    const after = distinct[index + 1];
    return !before || !after || !((before[0] === point[0] && point[0] === after[0]) || (before[1] === point[1] && point[1] === after[1]));
  });
};

const toSegments = (points: Point[]) =>
  points.slice(1).map((point, index): Rect => {
    const before = points[index];
    return {
      x: Math.min(before[0], point[0]),
      y: Math.min(before[1], point[1]),
      w: Math.abs(before[0] - point[0]),
      h: Math.abs(before[1] - point[1]),
    };
  });

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const grow = (area: Rect, by: number): Rect => ({ x: area.x - by, y: area.y - by, w: area.w + 2 * by, h: area.h + 2 * by });

const placeLabel = (text: string, segments: Rect[], solid: Rect[], lines: Rect[]) => {
  const w = textWidth(text, smallSize);
  const h = 15;
  const options = [...segments]
    .sort((a, b) => b.w - a.w || b.h - a.h)
    .flatMap((segment) =>
      [0.5, 0.35, 0.65, 0.2, 0.8].flatMap((share): Rect[] => {
        const x = segment.x + segment.w * share;
        const y = segment.y + segment.h * share;
        return segment.w > 0
          ? [{ x: x - w / 2, y: y - h - 3, w, h }, { x: x - w / 2, y: y + 4, w, h }]
          : [{ x: x + 7, y: y - h / 2, w, h }, { x: x - w - 7, y: y - h / 2, w, h }, { x: x - w / 2, y: y - h / 2, w, h }];
      }),
    );
  const free = options.filter((option) => !solid.some((area) => overlaps(option, area)));
  return free.find((option) => !lines.some((line) => overlaps(option, grow(line, 1)))) ?? free[0] ?? options[0];
};

export const drawArchitecture = (spec: Architecture, describedBy: string): Drawing => {
  const nodes = new Map(spec.nodes.map((node) => [node.id, node]));
  const taken = new Set(spec.nodes.map((node) => `${node.col},${node.row}`));
  const labels = new Map(spec.nodes.map((node) => [node.id, wrap(node.label, boxWidth - 52, labelSize)]));
  const boxHeight = 40 + 17 * Math.max(...[...labels.values()].map((lines) => lines.length));
  const groups = findGroupBounds(spec);
  const depth = Math.max(0, ...groups.map((group) => group.level));

  const routes = spec.edges.map(([from, to]) => planRoute(nodes.get(from)!, nodes.get(to)!, taken));
  const ports = placePorts(routes, spec.nodes, boxHeight);
  const bends = routes.map((route) => {
    const aligned = route.from.row === route.to.row || (route.from.col === route.to.col && route.exit !== route.enter);
    const single = route.channels.length + (route.gutter === undefined ? 0 : 1) === 1;
    return !(aligned && single);
  });
  const channelTracks = assignTracks(routes.map((route, index) => (bends[index] ? route.channels : [])));
  const gutterTracks = assignTracks(routes.map((route, index) => (bends[index] && route.gutter !== undefined ? [route.gutter] : [])));

  const widestLabel = Math.max(0, ...spec.edges.map((edge) => textWidth(edge[2], smallSize)));
  const columnGap = Math.max(60, widestLabel + 28, 2 * groupPadding * depth + 24 + trackGap * channelTracks.most);
  const above = (groupPadding + groupTitle) * depth;
  const below = groupPadding * depth;
  const rowGap = Math.max(54, above + below + 28 + trackGap * gutterTracks.most);
  const boxAt = (col: number, row: number): Rect => ({ x: col * (boxWidth + columnGap), y: row * (boxHeight + rowGap), w: boxWidth, h: boxHeight });
  const channelX = (channel: number) => channel * (boxWidth + columnGap) - columnGap / 2;
  const gutterY = (gutter: number) => gutter * (boxHeight + rowGap) - (rowGap - below + above) / 2;

  const port = (node: Node, side: Side, offset: number): Point => {
    const box = boxAt(node.col, node.row);
    if (side === "left" || side === "right") return [side === "left" ? box.x : box.x + box.w, box.y + box.h / 2 + offset];
    return [box.x + box.w / 2 + offset, side === "top" ? box.y : box.y + box.h];
  };

  const paths = routes.map((route, index) => {
    const start = port(route.from, route.exit, ports[index].exit);
    const end = port(route.to, route.enter, ports[index].enter);
    const x = route.channels.map((channel, position) => channelX(channel) + (bends[index] ? channelTracks.offset(index, position) : 0));
    const y = route.gutter === undefined ? 0 : gutterY(route.gutter) + (bends[index] ? gutterTracks.offset(index, 0) : 0);
    if (x.length === 0) return simplify([start, [start[0], y], [end[0], y], end]);
    if (x.length === 1) return simplify([start, [x[0], start[1]], [x[0], end[1]], end]);
    return simplify([start, [x[0], start[1]], [x[0], y], [x[1], y], [x[1], end[1]], end]);
  });

  const boxes = spec.nodes.map((node) => ({ node, area: boxAt(node.col, node.row) }));
  const frames = groups.map((group) => {
    const first = boxAt(group.left, group.top);
    const last = boxAt(group.right, group.bottom);
    const pad = groupPadding * group.level;
    const title = groupTitle * group.level;
    const area = { x: first.x - pad, y: first.y - pad - title, w: last.x + last.w - first.x + 2 * pad, h: last.y + last.h - first.y + 2 * pad + title };
    return { label: group.label, area, title: { x: area.x + 10, y: area.y + 4, w: textWidth(group.label, smallSize), h: 16 } };
  });

  const segments = paths.map(toSegments);
  const solid = [...boxes.map(({ area }) => grow(area, 2)), ...frames.map(({ title }) => title)];
  const placed = spec.edges.map((edge, index) => {
    const others = segments.flatMap((list, other) => (other === index ? [] : list));
    const area = placeLabel(edge[2], segments[index], solid, others);
    solid.push(area);
    return area;
  });

  const everything = [...boxes.map(({ area }) => area), ...frames.map(({ area }) => area), ...segments.flat(), ...placed];
  const left = Math.min(...everything.map((area) => area.x)) - 10;
  const top = Math.min(...everything.map((area) => area.y)) - 10;
  const size = {
    x: left,
    y: top,
    w: Math.max(...everything.map((area) => area.x + area.w)) + 10 - left,
    h: Math.max(...everything.map((area) => area.y + area.h)) + 10 - top,
  };

  const body = [
    ...frames.map(({ area }) => rect(area, "group", tokens.radius.surface)),
    ...paths.map((points, index) => {
      const path = points.map(([x, y]) => `${round(x)} ${round(y)}`).join("L");
      return `<path d="M${path}" class="${spec.edges[index][3] ? "line line-new" : "line"}" marker-end="url(#arrow)"/>`;
    }),
    ...frames.map((frame) => label(frame.label, frame.title.x, frame.title.y + 12, "small halo")),
    ...placed.map((area, index) => label(spec.edges[index][2], area.x + area.w / 2, area.y + 11.5, "small halo", "middle")),
    ...boxes.map(({ node, area }) => {
      const kind = kinds[node.kind];
      const lines = labels.get(node.id)!;
      const text = lines.map((line, index) => label(line, area.x + 44, area.y + 24 + index * 17, "strong"));
      return `<g data-kind="${node.kind}">${rect(area, kind.style)}<use href="#icon-${node.icon}" x="${round(area.x + 9)}" y="${round(area.y + area.h / 2 - 13)}" width="26" height="26" class="icon"/>${text.join("")}${label(kind.label, area.x + 44, area.y + 24 + lines.length * 17, "small")}</g>`;
    }),
  ];

  const name = (id: string) => nodes.get(id)!.label;
  return {
    svg: canvas(size, spec.claim, describedBy, body.join("")),
    key: describeKinds(
      spec.nodes.map((node) => node.kind),
      [
        ...(spec.edges.some((edge) => edge[3]) ? ["thick arrows are new"] : []),
        ...(spec.groups.length ? ["dotted frames are groups"] : []),
      ],
    ),
    description: [
      ...spec.nodes.map((node) => `${node.label}: ${kinds[node.kind].label}.`),
      ...spec.groups.map((group) => `${group.label} contains ${group.nodes.map(name).join(", ")}.`),
      ...spec.edges.map((edge) => `${name(edge[0])} to ${name(edge[1])}: ${edge[2]}${edge[3] ? " (new)" : ""}.`),
    ],
  };
};
