"use client";

import type { LucideIcon } from "lucide-react";
import { useCallback, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "./cn";
import { isNarrow, layout, type Box, type Line } from "./graph-layout";

type Node = {
  id: string;
  name: string;
  icon: LucideIcon;
  busy?: boolean;
  // Not there yet, or never going to be.
  quiet?: boolean;
  strong?: boolean;
  state: string;
  time?: ReactNode;
};

type GraphProps = { label: string; nodes: Node[]; lines: Line[]; chosen?: string; onChoose: (id: string) => void };

const ways: Record<string, [x: number, y: number]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };

// The nearest node that way, and what is straight ahead counts as nearer.
function nextTo(from: Box, boxes: Map<string, Box>, [wayX, wayY]: [number, number]) {
  const found = [...boxes].flatMap(([id, box]) => {
    const dx = box.x + box.width / 2 - from.x - from.width / 2;
    const dy = box.y + box.height / 2 - from.y - from.height / 2;
    const ahead = dx * wayX + dy * wayY;
    return ahead > 4 ? [{ id, far: ahead + 2 * Math.abs(wayX ? dy : dx) }] : [];
  });
  return found.sort((a, b) => a.far - b.far)[0]?.id;
}

function afterWords(id: string, nodes: Node[], lines: Line[]) {
  const before = lines.flatMap(({ from, to }) => (to === id ? (nodes.find((node) => node.id === from)?.name ?? []) : []));
  if (!before.length) return "";
  return `, after ${before.length > 3 ? `${before.length} steps` : before.join(" and ")}`;
}

// Nodes joined by lines, from top to bottom. It is one stop for the Tab key, and the arrows move between the nodes.
export function Graph({ label, nodes, lines, chosen, onChoose }: GraphProps) {
  const [width, setWidth] = useState(0);
  const [held, setHeld] = useState<string>();
  const list = useRef<HTMLUListElement>(null);
  const measure = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    setWidth(element.clientWidth);
    const watch = new ResizeObserver(() => setWidth(element.clientWidth));
    watch.observe(element);
    return () => watch.disconnect();
  }, []);

  // A graph is asked for every few seconds and is nearly always the same, so it is placed again only when it changed.
  const shape = JSON.stringify([nodes.map(({ id, name }) => ({ id, name })), lines]);
  const { boxes, heads, path, height } = useMemo(() => {
    const [leaves, links] = JSON.parse(shape) as [{ id: string; name: string }[], Line[]];
    return layout(width ? leaves : [], links, width);
  }, [shape, width]);
  const stop = [held, chosen].find((id) => id && boxes.has(id)) ?? nodes[0]?.id;

  function move(event: KeyboardEvent, id: string) {
    const way = ways[event.key];
    const next = way ? nextTo(boxes.get(id)!, boxes, way) : event.key === "Home" ? nodes[0]?.id : event.key === "End" ? nodes.at(-1)?.id : undefined;
    if (!way && !next) return;
    event.preventDefault();
    if (!next) return;
    setHeld(next);
    list.current?.querySelector<HTMLElement>(`[data-node="${CSS.escape(next)}"]`)?.focus();
  }

  return (
    <div ref={measure} className="relative" style={{ height }}>
      <svg aria-hidden width={width} height={height} className="pointer-events-none absolute inset-0 text-(--line)">
        <path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" />
        {heads.map(({ x, y, side }) => (
          <path key={`${x} ${y}`} d={side ? `M${x} ${y}l-6 -4v8z` : `M${x} ${y}l-4 -6h8z`} fill="currentColor" />
        ))}
      </svg>
      <ul ref={list} aria-label={label}>
        {nodes.map(({ id, name, icon: Icon, busy, quiet, strong, state, time }) => {
          const box = boxes.get(id);
          if (!box) return null;
          const narrow = isNarrow(box);
          return (
            <li key={id} className="absolute" style={{ left: box.x, top: box.y, width: box.width, height: box.height }}>
              <button
                type="button"
                data-node={id}
                aria-pressed={id === chosen}
                tabIndex={id === stop ? 0 : -1}
                onClick={() => {
                  setHeld(id);
                  onChoose(id);
                }}
                onKeyDown={(event) => move(event, id)}
                className={cn(
                  "grid size-full scroll-mt-4 scroll-mb-[62cqh] grid-cols-[1rem_minmax(0,1fr)] content-center gap-x-2 rounded-lg border border-(--line) bg-card px-2.5 text-left hover:bg-(--card-hover) xl:scroll-mb-4",
                  quiet && "border-dashed bg-background text-muted-foreground",
                  strong && "border-2 border-foreground",
                  id === chosen && "outline-3 -outline-offset-1 outline-foreground",
                )}
              >
                <Icon aria-hidden className={cn("mt-0.5 size-4", busy && "motion-safe:animate-spin")} />
                <span className={cn("line-clamp-3 text-base wrap-anywhere", !quiet && "font-medium")}>{name}</span>
                <span className={cn("col-start-2 truncate text-sm", narrow && "h-8 whitespace-normal")}>
                  <span className={quiet ? undefined : "font-medium"}>{state}</span>
                  {time && (
                    <span className={cn("text-muted-foreground", narrow && "block truncate")}>
                      <span className={narrow ? "sr-only" : undefined}>, </span>
                      {time}
                    </span>
                  )}
                </span>
                <span className="sr-only">{afterWords(id, nodes, lines)}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
