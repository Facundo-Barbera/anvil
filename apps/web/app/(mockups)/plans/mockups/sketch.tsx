import type { ReactNode } from "react";

const box = (x: number, y: number, width: number, height: number, more = "fill-tint-strong") => <rect key={`${x} ${y}`} x={x} y={y} width={width} height={height} rx="1.5" className={more} />;
const ink = "fill-foreground";
const line = "fill-none stroke-foreground";

const drawings: Record<string, ReactNode> = {
  "arch-entities": (
    <>
      {[[8, 20], [8, 44]].map(([x, y]) => <path key={y} d={`M${x} ${y}h44v16H${x + 5}l-5 5z`} className={line} />)}
      <path d="M62 20h34l8 8v42H62z M96 20v8h8" className={line} />
      {[36, 44, 52].map((y) => box(67, y, 30, 2))}
      <rect x="67" y="60" width="18" height="6" rx="1.5" className={ink} />
      {[20, 40, 60].map((y, row) => [0, 1, 2, 3, 4].map((at) => box(116 + at * 12, y, 9, 9, at === 4 - row ? ink : "fill-tint-strong")))}
      <path d="M57 14v64 M109 14v64" className="stroke-hairline" />
    </>
  ),
  "arch-projects": (
    <>
      <rect width="38" height="90" className="fill-sidebar" />
      {[14, 28, 42].map((y, at) => box(6, y, 26, 8, at ? "fill-tint-strong" : ink))}
      {[60, 67, 74].map((y) => box(6, y, 20, 2))}
      {[12, 50].map((y) => <rect key={y} x="46" y={y} width="126" height="30" rx="3" className={line} />)}
      {[18, 26, 34, 56, 64, 72].map((y, at) => [box(51, y, 5, 5, at === 0 ? ink : "fill-tint-strong"), box(60, y + 1, 70 - at * 5, 2.5), box(154, y + 1, 12, 2.5)])}
    </>
  ),
  "arch-lifecycle": (
    <>
      <rect width="66" height="90" className="fill-sidebar" />
      {[12, 34].map((y, at) => (
        <g key={y}>
          <rect x="5" y={y} width="56" height="18" rx="2" className={at ? "fill-tint-strong" : "fill-card stroke-foreground"} />
          {[0, 1, 2].map((stage) => box(10 + stage * 10, y + 9, 7, 5, stage === 2 - at ? ink : "fill-tint-strong stroke-foreground"))}
          {box(10, y + 4, 36, 2.5, ink)}
        </g>
      ))}
      {[60, 68].map((y) => box(8, y, 42, 3))}
      {[77, 82].map((y) => box(8, y, 30, 1.5))}
      <path d="M78 24h28 M110 24h28 M142 24h28" className="stroke-foreground stroke-2" />
      {[34, 46, 58, 70].map((y, at) => box(78, y, 92 - at * 9, 6))}
    </>
  ),
  "arch-hybrid": (
    <>
      <rect width="48" height="90" className="fill-sidebar" />
      {[12, 20].map((y) => [box(6, y, 5, 5, ink), box(14, y + 1, 26, 2.5, ink)])}
      {[34, 42, 58, 66].map((y) => [box(6, y, 5, 5), box(14, y + 1, 22, 2.5)])}
      {box(58, 10, 74, 4, ink)}
      {[58, 116].map((x) => <rect key={x} x={x} y="20" width="54" height="26" rx="3" className="fill-none stroke-foreground stroke-2" />)}
      {[58, 116].map((x) => [box(x + 5, 26, 34, 2.5), box(x + 30, 36, 18, 6, ink)])}
      {[54, 65, 76].map((y) => [box(58, y, 6, 6), box(68, y + 2, 60, 2.5), ...[0, 1, 2].map((at) => box(146 + at * 8, y, 6, 6))])}
    </>
  ),
};

// What the layout of a proposal looks like from far away.
export const Sketch = ({ of }: { of: string }) => <svg viewBox="0 0 180 90" aria-hidden className="w-full rounded-md border bg-background">{drawings[of]}</svg>;
