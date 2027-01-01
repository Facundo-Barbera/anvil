import { describeKinds, kinds } from "../kinds";
import type { Timeline } from "../spec";
import { canvas, label, labelSize, rect, smallSize, type Drawing } from "../svg";
import { endSentence, round, textWidth, wrap } from "../text";

const nameWidth = 130;
const top = 30;
const inset = 2;
const padding = 8;
const longestPart = 120;

type Bar = Timeline["lanes"][number]["bars"][number];

const stack = (bars: Bar[]) => {
  const ends: number[] = [];
  const sorted = bars.map((bar, index) => ({ bar, index })).sort((a, b) => a.bar.from - b.bar.from || a.index - b.index);
  return sorted.map(({ bar }) => {
    const free = ends.findIndex((end) => end <= bar.from);
    const row = free === -1 ? ends.length : free;
    ends[row] = bar.to;
    return { bar, row };
  });
};

const findUnitWidth = (spec: Timeline) => {
  const needed = spec.lanes.flatMap((lane) =>
    lane.bars.map((bar) => {
      const words = [...bar.label.split(/\s+/), kinds[`bar-${bar.kind}`].label];
      const widest = Math.min(longestPart, Math.max(...words.map((word) => textWidth(word, labelSize))));
      return (widest + 2 * (inset + padding)) / (bar.to - bar.from);
    }),
  );
  return Math.ceil(Math.max(590 / spec.length, textWidth(`${spec.unit} ${spec.length}`, smallSize) + 12, ...needed));
};

export const drawTimeline = (spec: Timeline, describedBy: string): Drawing => {
  const unit = findUnitWidth(spec);
  const at = (value: number) => nameWidth + value * unit;
  const width = at(spec.length) + 20;

  const bars: string[] = [];
  const names: string[] = [];
  let y = top + 10;
  for (const lane of spec.lanes) {
    const stacked = stack(lane.bars).map(({ bar, row }) => ({
      bar,
      row,
      lines: wrap(bar.label, (bar.to - bar.from) * unit - 2 * (inset + padding), labelSize),
    }));
    const rows = Math.max(...stacked.map(({ row }) => row)) + 1;
    const heights = Array.from({ length: rows }, (_, row) =>
      28 + 16 * Math.max(...stacked.filter((item) => item.row === row).map(({ lines }) => lines.length)),
    );
    const tops = heights.map((_, row) => y + heights.slice(0, row).reduce((sum, height) => sum + height + 6, 0));
    const title = wrap(lane.name, nameWidth - 16, labelSize);
    title.forEach((line, index) => names.push(label(line, 4, y + 20 + index * 16, "strong")));

    for (const { bar, row, lines } of stacked) {
      const kind = kinds[`bar-${bar.kind}`];
      const area = { x: at(bar.from) + inset, y: tops[row], w: (bar.to - bar.from) * unit - 2 * inset, h: heights[row] };
      const middle = area.x + area.w / 2;
      const widest = Math.max(textWidth(kind.label, smallSize), ...lines.map((line) => textWidth(line, labelSize)));
      const chipWidth = Math.min(area.w - 4, widest + padding);
      const chip = { x: middle - chipWidth / 2, y: area.y + 5, w: chipWidth, h: area.h - 10 };
      const pattern = kind.style === "box" ? "" : rect(area, `fill-${kind.style}`) + rect(chip, "chip");
      const text = lines.map((line, index) => label(line, middle, area.y + 19 + index * 16, "", "middle"));
      bars.push(
        `<g data-kind="bar-${bar.kind}">${rect(area, "box")}${pattern}${text.join("")}${label(kind.label, middle, area.y + 19 + lines.length * 16, "small", "middle")}</g>`,
      );
    }
    y = Math.max(tops[rows - 1] + heights[rows - 1], y + 10 + title.length * 16) + 16;
  }

  const grid = Array.from({ length: spec.length + 1 }, (_, index) => {
    const line = `<path d="M${at(index)} ${top}V${y}" class="grid"/>`;
    return index < spec.length ? line + label(`${spec.unit} ${index + 1}`, at(index) + unit / 2, 20, "small", "middle") : line;
  });

  let gate = "";
  let left = 0;
  let right = width;
  if (spec.gate) {
    const x = at(spec.gate.at);
    const leftSide = x > width / 2;
    const size = textWidth(spec.gate.label, labelSize) + 14;
    left = leftSide ? Math.min(0, x - size) : 0;
    right = leftSide ? width : Math.max(width, x + size);
    gate = `<path d="M${x} ${top - 2}V${y + 2}" class="gate"/><path d="M${x} ${y}l7 7-7 7-7-7z" class="mark"/>${label(spec.gate.label, leftSide ? x - 13 : x + 13, y + 12, "strong", leftSide ? "end" : "start")}`;
  }

  const describeBar = (bar: Bar) =>
    `${bar.label} (${kinds[`bar-${bar.kind}`].label}) ${bar.to - bar.from === 1 ? `in ${spec.unit} ${bar.to}` : `from ${spec.unit} ${bar.from + 1} to ${spec.unit} ${bar.to}`}`;
  const gateText = spec.gate
    ? endSentence(`${spec.gate.at === 0 ? `Before ${spec.unit} 1` : `After ${spec.unit} ${spec.gate.at}`}: ${spec.gate.label}`)
    : "Nothing here is hard to undo.";
  return {
    svg: canvas({ x: left, y: 0, w: round(right - left), h: y + 22 }, spec.claim, describedBy, grid.join("") + gate + names.join("") + bars.join("")),
    key: `${describeKinds(
      spec.lanes.flatMap((lane) => lane.bars.map((bar) => `bar-${bar.kind}` as const)),
      spec.gate ? ["the heavy dashed line with a diamond is the point that is hard to undo"] : [],
    )}${spec.gate ? "" : ` ${gateText}`}`,
    description: [
      ...spec.lanes.map((lane) => `${lane.name}: ${stack(lane.bars).map(({ bar }) => describeBar(bar)).join("; ")}.`),
      gateText,
    ],
  };
};
