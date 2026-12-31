"use client";

import { Maximize, RotateCw, ZoomIn, ZoomOut, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import { LABEL, layout, SLIM, type Box, type Item, type Line } from "./graph-layout";

export type { Line };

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
  // In a loop: which time it runs, and what the last review said, in a few words.
  round?: number;
  feedback?: string | null;
};

type GraphProps = { label: string; nodes: Node[]; lines: Line[]; chosen?: string; onChoose: (id: string) => void };

type Size = { width: number; height: number };
// Where the graph is behind its window. `keep` is a node that stays in sight when the window changes, and `live` says
// that a hand moves it, so it follows at once.
type View = { x: number; y: number; scale: number; keep?: string; live?: boolean };
type Point = { x: number; y: number };

// The text of a node is 14 px. Under this scale it would be smaller than 13 px, so the graph opens at its full size.
const READABLE = 13 / 14;
// In a window as narrow as a phone the graph goes from top to bottom, so that it is whole there and its text can be read.
const NARROW = 640;
const CLOSEST = 2;
const ZOOM = 1.25;
const LEAST_HEIGHT = 200;
// How much of the window the graph can take, so that the page around it stays in sight.
const SHARE = 0.6;
const EDGE = 12;
const DRAG = 5;
const PAUSE_MS = 200;
const MAP = { width: 160, height: 40 };

const ways: Record<string, [x: number, y: number]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };

const between = (least: number, value: number, most: number) => Math.min(most, Math.max(least, value));

// The nearest node that way, and what is straight ahead counts as nearer.
function nextTo(from: Box, boxes: Map<string, Box>, [wayX, wayY]: [number, number]) {
  const found = [...boxes].flatMap(([id, box]) => {
    const [dx, dy] = [box.x - from.x, box.y - from.y];
    const ahead = dx * wayX + dy * wayY;
    return ahead > 4 ? [{ id, far: ahead + 2 * Math.abs(wayX ? dy : dx) }] : [];
  });
  return found.sort((a, b) => a.far - b.far)[0]?.id;
}

const isLater = ({ round = 1 }: Node) => round > 1;

function afterWords(id: string, nodes: Node[], lines: Line[]) {
  const before = lines.flatMap(({ from, to, kind }) => (to === id && kind !== "loop" ? (nodes.find((node) => node.id === from)?.name ?? []) : []));
  if (!before.length) return "";
  return `, after ${before.length > 3 ? `${before.length} steps` : before.join(" and ")}`;
}

const wholeOf = (graph: Size, room: Size) => Math.min(1, room.width / graph.width, room.height / graph.height);

// What fits is in the middle, and what does not fit never leaves its window.
function settled(view: View, graph: Size, room: Size, boxes: Map<string, Box>): View {
  const scale = between(wholeOf(graph, room), view.scale, CLOSEST);
  const box = view.keep === undefined ? undefined : boxes.get(view.keep);
  const along = (at: number, side: "width" | "height", start?: number) => {
    const free = room[side] - graph[side] * scale;
    if (free >= -0.5) return free / 2;
    const seen = start === undefined || !box ? at : between(EDGE - start * scale, at, room[side] - EDGE - (start + box[side]) * scale);
    return between(free, seen, 0);
  };
  return { ...view, scale, x: along(view.x, "width", box?.x), y: along(view.y, "height", box?.y) };
}

const centred = (box: Box, room: Size): View => ({
  scale: 1,
  x: room.width / 2 - (box.x + box.width / 2),
  y: room.height / 2 - (box.y + box.height / 2),
});

const nearer = (view: View, by: number, at: Point, graph: Size, room: Size): View => {
  const scale = between(wholeOf(graph, room), view.scale * by, CLOSEST);
  const part = scale / view.scale;
  return { scale, x: at.x - (at.x - view.x) * part, y: at.y - (at.y - view.y) * part };
};

// Nodes joined by lines, from left to right or in a narrow window from top to bottom, on a canvas to move and zoom. It is one stop for the Tab key, and the arrows
// move between the nodes. A finger moves it sideways and the page up and down, so it never holds the page back.
export function Graph({ label, nodes, lines, chosen, onChoose }: GraphProps) {
  const [room, setRoom] = useState<{ width: number; most: number | null }>();
  const [moved, setMoved] = useState<View>();
  const [held, setHeld] = useState<string>();
  const canvas = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const dragged = useRef(false);

  const measure = useCallback((element: HTMLDivElement | null) => {
    canvas.current = element;
    if (!element) return;
    const look = () => setRoom({ width: element.clientWidth, most: matchMedia("(pointer: coarse)").matches ? null : innerHeight * SHARE });
    look();
    const watch = new ResizeObserver(look);
    watch.observe(element);
    addEventListener("resize", look);
    return () => {
      watch.disconnect();
      removeEventListener("resize", look);
    };
  }, []);

  // A graph is asked for every few seconds and is nearly always the same, so it is placed again only when it changed.
  const shape = JSON.stringify([nodes.map((node) => ({ id: node.id, rows: Number(isLater(node)) + Number(Boolean(node.feedback)) })), lines]);
  const narrow = room && room.width < NARROW ? room.width : null;
  const { boxes, heads, path, loops, ...graph } = useMemo(() => layout(...(JSON.parse(shape) as [Item[], Line[]]), narrow), [shape, narrow]);
  const nameOf = (id: string) => nodes.find((node) => node.id === id)?.name;
  // With a finger the page is what moves up and down, so there the graph has all the height it opens with.
  const size = { width: room?.width ?? 0, height: Math.max(LEAST_HEIGHT, Math.min(graph.height, room?.most ?? Infinity)) };
  const stop = [held, chosen].find((id) => id && boxes.has(id)) ?? nodes[0]?.id;

  const settle = (view: View) => settled(view, graph, size, boxes);
  // Until somebody moves it, it shows everything, or what matters now if everything would be too small to read.
  const whole = wholeOf(graph, size);
  const start = boxes.get(chosen ?? "") ?? [...boxes.values()][0];
  const view = settle(moved ?? (whole < READABLE && start ? centred(start, size) : { x: 0, y: 0, scale: whole }));
  const hidden = graph.width * view.scale > size.width + 1 || graph.height * view.scale > size.height + 1;

  // Several moves can come before the next picture, so each one starts from the last.
  const change = (next: (view: View) => View) => setMoved((last) => settle(next(last ? settle(last) : view)));
  const pan = (dx: number, dy: number, live = true) => change(({ x, y, scale }) => ({ x: x + dx, y: y + dy, scale, live }));
  const zoom = (by: number, at: Point = { x: size.width / 2, y: size.height / 2 }, live = false) => change((last) => ({ ...nearer(last, by, at, graph, size), live }));
  const fit = () => setMoved({ x: 0, y: 0, scale: 0 });
  const show = (id: string) => change(({ x, y, scale }) => ({ x, y, scale, keep: id }));

  // A mouse wheel zooms, and two fingers on a touchpad move, or zoom when they pinch, which arrives with Ctrl. What the
  // canvas has no use for goes to the page, and so does a turn of the wheel that began outside.
  const wheel = useRef({ at: 0, does: "page" as "page" | "zoom" | "pan" });
  const turn = useEffectEvent((event: WheelEvent) => {
    const element = canvas.current;
    if (!element) return;
    const pinches = event.ctrlKey || event.metaKey;
    if (event.timeStamp - wheel.current.at > PAUSE_MS) {
      const isMouse = event.deltaMode !== 0 || (!event.deltaX && !event.shiftKey && Math.abs(event.deltaY) >= 50);
      wheel.current.does = !element.contains(event.target as Element) ? "page" : isMouse ? "zoom" : "pan";
    }
    wheel.current.at = event.timeStamp;
    if (!element.contains(event.target as Element) || (wheel.current.does === "page" && !pinches)) return;
    const { left, top } = element.getBoundingClientRect();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? size.height : 1;
    const [dx, dy] = event.shiftKey && !event.deltaX ? [event.deltaY * unit, 0] : [event.deltaX * unit, event.deltaY * unit];
    if (pinches || wheel.current.does === "zoom") {
      const by = Math.exp(between(-100, dy, 100) * (pinches && Math.abs(dy) < 50 ? -0.01 : -0.002));
      if (!pinches && nearer(view, by, { x: 0, y: 0 }, graph, size).scale === view.scale) return;
      event.preventDefault();
      return zoom(by, { x: event.clientX - left, y: event.clientY - top }, true);
    }
    const next = settle({ x: view.x - dx, y: view.y - dy, scale: view.scale });
    if (next.x === view.x && next.y === view.y) return;
    event.preventDefault();
    pan(-dx, -dy);
  });
  useEffect(() => {
    const listen = (event: WheelEvent) => turn(event);
    addEventListener("wheel", listen, { passive: false });
    return () => removeEventListener("wheel", listen);
  }, []);

  function drag(event: PointerEvent<HTMLDivElement>) {
    const before = pointers.current.get(event.pointerId);
    if (!before) return;
    const now = { x: event.clientX, y: event.clientY };
    const [other] = [...pointers.current].flatMap(([id, point]) => (id === event.pointerId ? [] : [point]));
    // A press that shakes a little is still a press.
    if (!dragged.current && !other && Math.hypot(now.x - before.x, now.y - before.y) < DRAG) return;
    dragged.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, now);
    if (!other) return pan(now.x - before.x, now.y - before.y);
    const { left, top } = event.currentTarget.getBoundingClientRect();
    const by = Math.hypot(now.x - other.x, now.y - other.y) / Math.max(1, Math.hypot(before.x - other.x, before.y - other.y));
    const middle = (point: Point) => ({ x: (point.x + other.x) / 2 - left, y: (point.y + other.y) / 2 - top });
    const [from, to] = [middle(before), middle(now)];
    change((last) => {
      const next = nearer(last, by, from, graph, size);
      return { ...next, x: next.x + to.x - from.x, y: next.y + to.y - from.y, live: true };
    });
  }

  function release({ pointerId }: PointerEvent) {
    pointers.current.delete(pointerId);
    // The click of this press comes right after it, and then the next one counts again.
    if (!pointers.current.size) setTimeout(() => (dragged.current = false));
  }

  function press(event: KeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const act: Record<string, () => void> = { "+": () => zoom(ZOOM), "=": () => zoom(ZOOM), "-": () => zoom(1 / ZOOM), "0": fit };
    const way = ways[event.key];
    if (way && event.shiftKey) pan((-way[0] * size.width) / 4, (-way[1] * size.height) / 4, false);
    else if (act[event.key]) act[event.key]!();
    else return;
    event.preventDefault();
  }

  function move(event: KeyboardEvent, id: string) {
    if (event.shiftKey) return;
    const way = ways[event.key];
    const next = way ? nextTo(boxes.get(id)!, boxes, way) : event.key === "Home" ? nodes[0]?.id : event.key === "End" ? nodes.at(-1)?.id : undefined;
    if (!way && !next) return;
    event.preventDefault();
    if (!next) return;
    setHeld(next);
    list.current?.querySelector<HTMLElement>(`[data-node="${CSS.escape(next)}"]`)?.focus();
  }

  function pointAt(event: PointerEvent<SVGSVGElement>) {
    if (!event.buttons) return;
    const { left, top, width, height } = event.currentTarget.getBoundingClientRect();
    const [x, y] = [((event.clientX - left) / width) * graph.width, ((event.clientY - top) / height) * graph.height];
    change(({ scale }) => ({ scale, x: size.width / 2 - x * scale, y: size.height / 2 - y * scale, live: true }));
  }

  const seen = { x: Math.max(0, -view.x / view.scale), y: Math.max(0, -view.y / view.scale) };
  const small = Math.min(MAP.width / graph.width, MAP.height / graph.height);
  return (
    <div role="group" aria-label={`${label}, as a graph`} onKeyDown={press} className="overflow-clip rounded-lg border">
      <div
        ref={measure}
        className={cn("relative touch-pan-y overflow-clip select-none", hidden && "cursor-grab active:cursor-grabbing")}
        style={{ height: size.height }}
        onPointerDown={(event) => {
          if (event.button) return;
          if (!pointers.current.size) dragged.current = false;
          pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
        }}
        onPointerMove={drag}
        onPointerUp={release}
        onPointerCancel={release}
        onPointerLeave={(event) => !dragged.current && release(event)}
        onClickCapture={(event) => dragged.current && event.stopPropagation()}
      >
        {room && (
          <div
            className={cn("absolute top-0 left-0 origin-top-left", !view.live && "motion-safe:transition-transform motion-safe:duration-200")}
            style={{ width: graph.width, height: graph.height, transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
          >
            <svg aria-hidden width={graph.width} height={graph.height} className="pointer-events-none absolute inset-0 text-(--line)">
              <path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" />
              <path d={heads} fill="currentColor" />
              {loops.map(({ from, to, d, head }) => (
                <g key={`${from} ${to}`} className="text-foreground">
                  <path d={d} fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="6 4" />
                  <path d={head} fill="currentColor" />
                </g>
              ))}
            </svg>
            {narrow === null && loops.map(({ from, to, label: words, x, y, width }) => (
              // The list below the canvas says the same to a screen reader.
              <div key={`${from} ${to}`} aria-hidden className="absolute flex justify-center" style={{ left: x - width / 2, top: y - LABEL / 2, width, height: LABEL }}>
                <span title={words} className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-full border border-(--line) bg-card px-2.5 font-mono text-sm font-medium">
                  <RotateCw className="size-3.5 shrink-0" />
                  <span className="truncate">{words}</span>
                </span>
              </div>
            ))}
            {/* Its steps are placed by hand, so without a size of its own the list would be an empty box for a screen reader. */}
            <ul ref={list} aria-label={label} className="size-full">
              {nodes.map((node) => {
                const { id, name, icon: Icon, busy, quiet, strong, state, time, round, feedback } = node;
                const box = boxes.get(id)!;
                // Its words get the whole width, below the icon.
                const slim = box.width <= SLIM;
                return (
                  <li key={id} className="absolute" style={{ left: box.x, top: box.y, width: box.width, height: box.height }}>
                    <button
                      type="button"
                      data-node={id}
                      title={name}
                      aria-pressed={id === chosen}
                      tabIndex={id === stop ? 0 : -1}
                      // Under a pointer nothing moves before the press is over.
                      onFocus={() => !pointers.current.size && show(id)}
                      onClick={() => {
                        setHeld(id);
                        show(id);
                        onChoose(id);
                      }}
                      onKeyDown={(event) => move(event, id)}
                      className={cn(
                        "grid size-full scroll-mt-4 scroll-mb-[62cqh] content-center gap-x-2 rounded-lg border border-(--line) bg-card px-2.5 text-left hover:bg-(--card-hover) xl:scroll-mb-4",
                        slim ? "grid-cols-1" : "grid-cols-[1rem_minmax(0,1fr)]",
                        quiet && "border-dashed bg-background text-muted-foreground",
                        strong && "border-2 border-foreground",
                        id === chosen && "outline-3 -outline-offset-1 outline-foreground",
                      )}
                    >
                      <Icon aria-hidden className={cn("mt-0.5 size-4", busy && "motion-safe:animate-spin")} />
                      <span className={cn("text-base wrap-anywhere", slim ? "line-clamp-3" : "line-clamp-2", !quiet && "font-medium")}>{name}</span>
                      <span className={cn("truncate text-base", !slim && "col-start-2", !quiet && "font-medium")}>{state}</span>
                      {time && (
                        <span className={cn("truncate text-base text-muted-foreground", !slim && "col-start-2")}>
                          <span className="sr-only">, </span>
                          {time}
                        </span>
                      )}
                      {isLater(node) && (
                        <span className={cn("flex items-center gap-1.5 text-base font-medium", !slim && "col-start-2")}>
                          <span className="sr-only">, </span>
                          <RotateCw aria-hidden className="size-3.5 shrink-0" />
                          Round {round}
                        </span>
                      )}
                      {feedback && (
                        <span title={feedback} className={cn("truncate text-base text-muted-foreground", !slim && "col-start-2")}>
                          <span className="sr-only">, feedback: </span>
                          {feedback}
                        </span>
                      )}
                      <span className="sr-only">{afterWords(id, nodes, lines)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
      {loops.length > 0 && (
        // In a narrow window the graph has no room for its labels, so there they are below it.
        <ul aria-label="Loops" className={cn("grid gap-2 border-t px-3 py-2 text-base", narrow === null && "sr-only")}>
          {loops.map(({ from, to, label: words }) => (
            <li key={`${from} ${to}`} className="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-2">
              <RotateCw aria-hidden className="mt-0.5 size-4" />
              <span className="font-medium wrap-anywhere">{words}</span>
              <span className="col-start-2 text-muted-foreground wrap-anywhere">
                From “{nameOf(from)}” back to “{nameOf(to)}”
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex min-h-12 items-center gap-1 border-t px-2 py-1">
        <Button variant="ghost" aria-label="Zoom out" aria-keyshortcuts="-" title="Zoom out (-)" className="touch:min-w-11" onClick={() => zoom(1 / ZOOM)}>
          <ZoomOut aria-hidden />
        </Button>
        <Button variant="ghost" aria-label="Zoom in" aria-keyshortcuts="+" title="Zoom in (+)" className="touch:min-w-11" onClick={() => zoom(ZOOM)}>
          <ZoomIn aria-hidden />
        </Button>
        <Button variant="ghost" aria-label="Show the whole graph" aria-keyshortcuts="0" title="Show the whole graph (0)" className="touch:min-w-11" onClick={fit}>
          <Maximize aria-hidden />
        </Button>
        {room && hidden && (
          <svg
            aria-hidden
            data-map
            viewBox={`0 0 ${graph.width} ${graph.height}`}
            preserveAspectRatio="none"
            // A long row would be a thread, so it is drawn higher than it is.
            style={{ width: Math.max(40, graph.width * small), height: Math.max(20, graph.height * small) }}
            className="mr-1 ml-auto shrink-0 cursor-pointer overflow-visible touch-none text-(--line)"
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              pointAt(event);
            }}
            onPointerMove={pointAt}
          >
            {nodes.map(({ id }) => (
              <rect key={id} {...boxes.get(id)!} fill="currentColor" className={id === chosen ? "text-foreground" : "opacity-50"} />
            ))}
            <rect
              {...seen}
              width={Math.min(graph.width - seen.x, size.width / view.scale)}
              height={Math.min(graph.height - seen.y, size.height / view.scale)}
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              vectorEffect="non-scaling-stroke"
              className="text-foreground"
            />
          </svg>
        )}
      </div>
    </div>
  );
}
