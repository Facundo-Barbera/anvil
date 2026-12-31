"use client";

import { ArrowLeft, ArrowRight, Download, ExternalLink, File, X, ZoomIn, ZoomOut } from "lucide-react";
import { Dialog } from "radix-ui";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type TouchEvent } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import { FIT, FileContent, hasZoom, zoomed, type Zoom } from "./viewer-content";

export type ViewerFile = {
  id: string;
  name: string;
  size: number;
  kind: "image" | "text" | "markdown" | "pdf" | "html" | "video" | "other";
  // Where the browser shows it from and where it saves it from. Null when anvil could not sign them.
  link: { url: string; download: string; expiresAt: string } | null;
};

// Reads the start of a file, up to `most` bytes, or all of it.
export type ReadFile = (url: string, options: { most?: number; signal: AbortSignal }) => Promise<ArrayBuffer>;

type Group = { files: ViewerFile[]; open: (id: string) => void; renew: () => Promise<void> };

const Context = createContext<Group>({ files: [], open: () => {}, renew: async () => {} });

export const useViewer = () => useContext(Context);

// New links are asked for this long before the old ones end.
const SPARE_MS = 60_000;
const SWIPE_PX = 60;
const CLOSE_PX = 100;
// A finger that moved this far says in which direction it goes.
const DECIDED_PX = 10;
const STEP = 1.5;

type ViewerProps = {
  files: ViewerFile[];
  // The id of the file that is open.
  shown: string | null;
  onShow: (id: string | null) => void;
  // Brings the files again, with new links.
  renew: () => Promise<void>;
  read: ReadFile;
  sizeOf: (bytes: number) => string;
  children: ReactNode;
};

// Opens the files that belong together, such as those of a thread. What is inside opens one with FileName or Pictures.
export function Viewer({ files, shown, onShow, renew: ask, read, sizeOf, children }: ViewerProps) {
  const opener = useRef<Element | null>(null);
  const asking = useRef<Promise<void> | null>(null);
  const renew = useCallback(
    () =>
      (asking.current ??= ask().finally(() => {
        asking.current = null;
      })),
    [ask],
  );
  const open = useCallback(
    (id: string) => {
      opener.current = document.activeElement;
      onShow(id);
    },
    [onShow],
  );
  const group = useMemo(() => ({ files, open, renew }), [files, open, renew]);
  const file = files.find(({ id }) => id === shown);
  return (
    <Context value={group}>
      {children}
      <Dialog.Root open={file !== undefined} onOpenChange={(open) => open || onShow(null)}>
        <Dialog.Portal>
          <Dialog.Content
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              // What listens to the keys is inside.
              (event.currentTarget as HTMLElement).querySelector<HTMLElement>("[data-shown]")?.focus();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (opener.current instanceof HTMLElement) opener.current.focus({ preventScroll: true });
            }}
            // What is below it in the tree of React would take the same keys.
            onKeyDown={(event) => event.stopPropagation()}
            className="fixed inset-0 z-50 bg-background text-foreground outline-none"
          >
            {file && <Shown file={file} files={files} onShow={onShow} renew={renew} read={read} sizeOf={sizeOf} />}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </Context>
  );
}

// Whether something under the finger can still scroll, so that a swipe means that and not another file.
function roomAround(target: Element, stage: Element) {
  const room = { left: false, right: false, up: false };
  for (let element: Element | null = target; element && element !== stage; element = element.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(element);
    if (/auto|scroll/.test(overflowX)) {
      room.left ||= element.scrollLeft > 1;
      room.right ||= element.scrollWidth - element.clientWidth - element.scrollLeft > 1;
    }
    if (/auto|scroll/.test(overflowY)) room.up ||= element.scrollTop > 1;
  }
  return room;
}

type Swipe = { x: number; y: number; room: ReturnType<typeof roomAround>; way: "x" | "y" | "none" | null; by: number };

type ShownProps = Pick<ViewerProps, "files" | "onShow" | "read" | "sizeOf"> & { file: ViewerFile; renew: () => Promise<void> };

function Shown({ file, files, onShow, renew, read, sizeOf }: ShownProps) {
  const { id, name, size, kind, link } = file;
  const stage = useRef<HTMLDivElement>(null);
  const swipe = useRef<Swipe | null>(null);
  const pinch = useRef<number | null>(null);
  // Pictures are looked at one after the other, and so is everything else.
  const row = files.filter((other) => (other.kind === "image") === (kind === "image"));
  const place = row.findIndex((other) => other.id === id);
  const [before, after] = [row[place - 1], row[place + 1]];
  const go = (to?: ViewerFile) => to && onShow(to.id);

  const [kept, setZoom] = useState<Zoom & { id: string }>({ ...FIT, id });
  const zoom = kept.id === id ? kept : FIT;
  const zoomBy = (factor: number, at?: { x: number; y: number }) =>
    setZoom((current) => ({ ...zoomed(current.id === id ? current : FIT, factor, stage.current!, at), id }));

  // A link that ended or a file that did not load gets a new link once. After that it is said that it did not work.
  const [trouble, setTrouble] = useState<{ id: string; url?: string; over: boolean } | null>(null);
  const tried = trouble?.id === id;
  const state = !tried || trouble.url !== link?.url ? (link ? "ready" : "waiting") : trouble.over ? "failed" : "waiting";
  const recover = useCallback(() => {
    const mine = { id, url: link?.url, over: false };
    setTrouble(mine);
    void renew().finally(() => setTrouble((current) => (current === mine ? { ...mine, over: true } : current)));
  }, [id, link?.url, renew]);
  // The new link can be the same as the last one, and is still worth a try.
  const retry = () => {
    const mine = { id, url: link?.url, over: false };
    setTrouble(mine);
    void renew().finally(() => setTrouble((current) => (current?.id === id ? null : current)));
  };
  const expiresAt = link?.expiresAt;
  useEffect(() => {
    const left = expiresAt ? Date.parse(expiresAt) - SPARE_MS - Date.now() : 0;
    if (left <= 0 && tried) return;
    const timer = setTimeout(() => (left > 0 ? void renew() : recover()), Math.max(0, left));
    return () => clearTimeout(timer);
  }, [expiresAt, tried, renew, recover]);

  function press(event: KeyboardEvent) {
    const { key, target, defaultPrevented, ctrlKey, metaKey, altKey } = event;
    if (defaultPrevented || ctrlKey || metaKey || altKey) return;
    // Text, a video and the like use the arrows themselves.
    const free = kind === "image" || !stage.current?.contains(target as Node);
    if (free && key === "ArrowLeft") go(before);
    else if (free && key === "ArrowRight") go(after);
    else if (!hasZoom(kind)) return;
    else if (key === "+" || key === "=") zoomBy(STEP);
    else if (key === "-") zoomBy(1 / STEP);
    else if (key === "0") setZoom({ ...FIT, id });
  }

  const drag = (x: number, y: number) => {
    stage.current!.style.transform = x || y ? `translate(${x}px, ${y}px)` : "";
    stage.current!.style.transition = x || y ? "none" : "";
  };
  const gapOf = ({ touches }: TouchEvent) => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);

  function touchStart(event: TouchEvent) {
    const touch = event.touches[0];
    drag(0, 0);
    swipe.current = null;
    pinch.current = event.touches.length === 2 && hasZoom(kind) ? gapOf(event) : null;
    if (event.touches.length !== 1 || (kind === "image" && zoom.scale > 1)) return;
    swipe.current = { x: touch.clientX, y: touch.clientY, room: roomAround(event.target as Element, stage.current!), way: null, by: 0 };
  }

  function touchMove(event: TouchEvent) {
    if (pinch.current && event.touches.length === 2) {
      const gap = gapOf(event);
      const [one, other] = [event.touches[0], event.touches[1]];
      zoomBy(gap / pinch.current, { x: (one.clientX + other.clientX) / 2, y: (one.clientY + other.clientY) / 2 });
      pinch.current = gap;
      return;
    }
    const mine = swipe.current;
    if (!mine) return;
    const [x, y] = [event.touches[0].clientX - mine.x, event.touches[0].clientY - mine.y];
    if (!mine.way && Math.hypot(x, y) > DECIDED_PX) {
      const sideways = Math.abs(x) > Math.abs(y);
      const free = sideways ? (x < 0 ? !mine.room.right : !mine.room.left) : y > 0 && !mine.room.up;
      mine.way = free ? (sideways ? "x" : "y") : "none";
    }
    if (mine.way !== "x" && mine.way !== "y") return;
    mine.by = mine.way === "x" ? x : Math.max(0, y);
    drag(mine.way === "x" ? x : 0, mine.way === "y" ? mine.by : 0);
  }

  function touchEnd() {
    const mine = swipe.current;
    swipe.current = null;
    pinch.current = null;
    if (!mine) return;
    drag(0, 0);
    if (mine.way === "y" && mine.by > CLOSE_PX) onShow(null);
    else if (mine.way === "x" && Math.abs(mine.by) > SWIPE_PX) go(mine.by < 0 ? after : before);
  }

  const secondary = "touch:min-w-11";
  return (
    <div
      data-shown
      tabIndex={-1}
      onKeyDown={press}
      className="grid h-dvh outline-none grid-cols-[minmax(0,1fr)_auto_auto] grid-rows-[auto_minmax(0,1fr)] pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] phone:grid-cols-[minmax(0,1fr)_auto] phone:grid-rows-[auto_minmax(0,1fr)_auto]"
    >
      <div aria-live="polite" className="flex min-w-0 items-baseline gap-3 self-center py-2 pr-2 pl-4 text-sm phone:grid phone:gap-0">
        <Dialog.Title className="truncate text-sm" title={name}>
          {name}
        </Dialog.Title>
        <Dialog.Description className="shrink-0 text-muted-foreground">
          {sizeOf(size)}
          {row.length > 1 && `, ${place + 1} of ${row.length}`}
        </Dialog.Description>
      </div>
      <div role="group" aria-label="Actions" className="flex items-center gap-1 py-2 phone:col-span-full phone:row-start-3 phone:justify-around phone:border-t phone:px-2 phone:py-1">
        {row.length > 1 && (
          <>
            {/* They stay in the way of the focus at both ends, so that it is not lost there. */}
            <Button variant="ghost" aria-label="Previous file" aria-disabled={!before} onClick={() => go(before)} className={cn(secondary, "aria-disabled:cursor-not-allowed aria-disabled:opacity-50")}>
              <ArrowLeft aria-hidden />
            </Button>
            <Button variant="ghost" aria-label="Next file" aria-disabled={!after} onClick={() => go(after)} className={cn(secondary, "aria-disabled:cursor-not-allowed aria-disabled:opacity-50")}>
              <ArrowRight aria-hidden />
            </Button>
          </>
        )}
        {hasZoom(kind) && (
          <>
            <Button variant="ghost" aria-label="Zoom out" onClick={() => zoomBy(1 / STEP)} className={secondary}>
              <ZoomOut aria-hidden />
            </Button>
            <Button variant="ghost" aria-label="Zoom in" onClick={() => zoomBy(STEP)} className={secondary}>
              <ZoomIn aria-hidden />
            </Button>
          </>
        )}
        {link && (
          <>
            <Button asChild variant="ghost" className={secondary}>
              <a href={link.download} download>
                <Download aria-hidden />
                <span className="phone:sr-only">Download</span>
              </a>
            </Button>
            <Button asChild variant="ghost" className={secondary}>
              <a href={link.url} target="_blank" rel="noreferrer">
                <ExternalLink aria-hidden />
                <span className="phone:sr-only">Open in a new tab</span>
              </a>
            </Button>
          </>
        )}
      </div>
      <Dialog.Close asChild>
        <Button variant="ghost" aria-label="Close the file" className="m-2 touch:min-w-11 phone:m-1 phone:col-start-2 phone:row-start-1">
          <X aria-hidden />
        </Button>
      </Dialog.Close>
      <div
        ref={stage}
        onTouchStart={touchStart}
        onTouchMove={touchMove}
        onTouchEnd={touchEnd}
        onTouchCancel={touchEnd}
        className="relative col-span-full row-start-2 grid min-h-0 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] border-t motion-safe:transition-transform"
      >
        {state === "ready" && link ? (
          <FileContent key={id} file={file} link={link} read={read} sizeOf={sizeOf} zoom={zoom} onZoomBy={zoomBy} onPan={(x, y) => setZoom((current) => ({ ...current, x, y, id }))} onFail={() => (tried ? setTrouble({ id, url: link.url, over: true }) : recover())} />
        ) : state === "failed" ? (
          <div role="alert" className="grid place-content-center justify-items-center gap-3 p-6 text-center text-sm">
            <p>This file could not be loaded.</p>
            <Button onClick={retry}>Try again</Button>
          </div>
        ) : (
          <p role="status" className="place-self-center text-sm text-muted-foreground">
            Loading the file
          </p>
        )}
      </div>
    </div>
  );
}

// The name of a file, which opens it. One that is still on its way has nothing to open yet.
export function FileName({ id, name, className }: { id?: string; name: string; className?: string }) {
  const { files, open } = useViewer();
  const look = cn("inline-flex items-center gap-2 text-left text-sm wrap-anywhere touch:min-h-11", className);
  const words = (
    <>
      <File aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0">{name}</span>
    </>
  );
  return id && files.some((file) => file.id === id) ? (
    <button type="button" aria-haspopup="dialog" onClick={() => open(id)} className={cn(look, "text-link underline decoration-1 underline-offset-4")}>
      {words}
    </button>
  ) : (
    <span className={look}>{words}</span>
  );
}
