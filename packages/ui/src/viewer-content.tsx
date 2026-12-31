"use client";

import { Download, File } from "lucide-react";
import { lazy, Suspense, useEffect, useEffectEvent, useMemo, useRef, useState, type PointerEvent } from "react";
import { Button } from "./button";
import { NumberedLines } from "./code-view";
import { Markdown } from "./markdown";
import { ToggleGroup, ToggleGroupItem } from "./toggle-group";
import type { ReadFile, ViewerFile } from "./viewer";

// Only who opens a PDF needs what draws it.
const PdfView = lazy(() => import("./pdf-view"));

// More text than this makes the page of a browser stop, and coloring it does so earlier.
const MOST_TEXT = 1024 ** 2;
const MOST_COLORED = 200_000;
const MOST_ZOOM = 12;

export type Zoom = { scale: number; x: number; y: number };
// The whole picture, or the whole width of a page.
export const FIT: Zoom = { scale: 1, x: 0, y: 0 };
export const hasZoom = (kind: ViewerFile["kind"]) => kind === "image" || kind === "pdf";

// A picture never leaves its place further than its own edge.
function within({ scale, x, y }: Zoom, stage: HTMLElement): Zoom {
  const picture = stage.querySelector("img");
  const most = (whole: number, seen: number) => Math.max(0, (whole * scale - seen) / 2);
  const [across, down] = picture ? [most(picture.offsetWidth, stage.clientWidth), most(picture.offsetHeight, stage.clientHeight)] : [0, 0];
  return { scale, x: Math.min(across, Math.max(-across, x)), y: Math.min(down, Math.max(-down, y)) };
}

// What is at `at` stays there. Without it, that is the middle.
export function zoomed({ scale, x, y }: Zoom, factor: number, stage: HTMLElement, at?: { x: number; y: number }): Zoom {
  const next = Math.min(MOST_ZOOM, Math.max(1, scale * factor));
  const { left, top, width, height } = stage.getBoundingClientRect();
  const [fromX, fromY] = at ? [at.x - left - width / 2, at.y - top - height / 2] : [0, 0];
  const grown = next / scale;
  return within({ scale: next, x: fromX - (fromX - x) * grown, y: fromY - (fromY - y) * grown }, stage);
}

type ContentProps = {
  file: ViewerFile;
  link: NonNullable<ViewerFile["link"]>;
  read: ReadFile;
  sizeOf: (bytes: number) => string;
  zoom: Zoom;
  onZoomBy: (factor: number, at?: { x: number; y: number }) => void;
  onPan: (x: number, y: number) => void;
  onFail: () => void;
};

const Loading = () => (
  <p role="status" className="place-self-center text-sm text-muted-foreground">
    Loading the file
  </p>
);

function useBytes(url: string, read: ReadFile, onFail: () => void, most?: number) {
  const [bytes, setBytes] = useState<ArrayBuffer | null>(null);
  const fail = useEffectEvent(onFail);
  useEffect(() => {
    const left = new AbortController();
    read(url, { most, signal: left.signal }).then(setBytes, () => left.signal.aborted || fail());
    return () => left.abort();
  }, [url, read, most]);
  return bytes;
}

function Picture({ url, name, zoom: { scale, x, y }, onZoomBy, onPan, onFail }: { url: string; name: string } & Pick<ContentProps, "zoom" | "onZoomBy" | "onPan" | "onFail">) {
  const box = useRef<HTMLDivElement>(null);
  const held = useRef(new Map<number, { x: number; y: number }>());
  const [loaded, setLoaded] = useState(false);
  const turn = useEffectEvent((event: WheelEvent) => {
    event.preventDefault();
    onZoomBy(Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.002)), { x: event.clientX, y: event.clientY });
  });
  // React listens to the wheel in a way that cannot keep the page from zooming too.
  useEffect(() => {
    const element = box.current!;
    const listen = (event: WheelEvent) => turn(event);
    element.addEventListener("wheel", listen, { passive: false });
    return () => element.removeEventListener("wheel", listen);
  }, []);

  function move(event: PointerEvent) {
    const from = held.current.get(event.pointerId);
    if (!from) return;
    const to = { x: event.clientX, y: event.clientY };
    held.current.set(event.pointerId, to);
    // Two fingers zoom, which the viewer does.
    if (held.current.size > 1 || scale === 1) return;
    const next = within({ scale, x: x + to.x - from.x, y: y + to.y - from.y }, box.current!);
    onPan(next.x, next.y);
  }
  const leave = (event: PointerEvent) => held.current.delete(event.pointerId);

  return (
    <div
      ref={box}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        held.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      }}
      onPointerMove={move}
      onPointerUp={leave}
      onPointerCancel={leave}
      onDoubleClick={({ clientX, clientY }) => onZoomBy(scale > 1 ? 1 / scale : 3, { x: clientX, y: clientY })}
      className={`relative grid touch-none grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] place-items-center overflow-hidden select-none ${scale > 1 ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in"}`}
    >
      {!loaded && (
        <div className="absolute inset-0 grid">
          <Loading />
        </div>
      )}
      {/* A signed address is used as it is, which an image optimizer cannot do. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={url}
        alt={name}
        draggable={false}
        onLoad={() => setLoaded(true)}
        onError={onFail}
        style={{ transform: `translate(${x}px, ${y}px) scale(${scale})` }}
        className="max-h-full max-w-full"
      />
    </div>
  );
}

const languageOf = (name: string) => /\.(\w+)$/.exec(name)?.[1].toLowerCase() ?? "text";

// JSON in one line gets lines, but only if nothing else about it changes, such as a number that is too long for JavaScript.
function withLines(text: string) {
  const tight = (written: string) => written.replace(/\s+/g, "");
  try {
    const value: unknown = JSON.parse(text);
    return tight(JSON.stringify(value)) === tight(text) ? JSON.stringify(value, null, 2) : text;
  } catch {
    return text;
  }
}

// Terminals write their colors into logs.
const COLORS = /\u001b\[[\d;]*[A-Za-z]/g;

function Text({ url, file: { name, size, kind }, read, sizeOf, onFail }: { url: string } & Pick<ContentProps, "file" | "read" | "sizeOf" | "onFail">) {
  const cut = size > MOST_TEXT;
  const bytes = useBytes(url, read, onFail, cut ? MOST_TEXT : undefined);
  const [show, setShow] = useState<"text" | "source">("text");
  const language = languageOf(name);
  const text = useMemo(() => {
    if (!bytes) return null;
    const written = new TextDecoder().decode(bytes).replace(COLORS, "").replace(/\r\n?/g, "\n");
    return (language === "json" && !cut ? withLines(written) : written).replace(/\n$/, "");
  }, [bytes, language, cut]);
  if (text === null) return <Loading />;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)]">
      <div className="grid justify-items-start gap-2 border-b px-4 py-2 text-sm empty:hidden">
        {cut && (
          <p>
            This is the first {sizeOf(MOST_TEXT)} of {sizeOf(size)}. Download the file to read the rest.
          </p>
        )}
        {kind === "markdown" && (
          <ToggleGroup type="single" aria-label="Show" value={show} onValueChange={(next: typeof show | "") => next && setShow(next)}>
            <ToggleGroupItem value="text">Formatted</ToggleGroupItem>
            <ToggleGroupItem value="source">Source</ToggleGroupItem>
          </ToggleGroup>
        )}
      </div>
      <div role="group" aria-label={`Text of ${name}`} tabIndex={0} className="row-start-2 overflow-auto overscroll-contain bg-card text-sm outline-offset-[-2px]">
        {!text ? (
          <p className="p-4 text-muted-foreground">This file is empty.</p>
        ) : kind === "markdown" && show === "text" ? (
          <div className="mx-auto max-w-176 px-4 py-6">
            <Markdown>{text}</Markdown>
          </div>
        ) : (
          <NumberedLines code={text} language={text.length > MOST_COLORED ? "text" : language} />
        )}
      </div>
    </div>
  );
}

function Pdf({ url, name, scale, read, onFail }: { url: string; name: string; scale: number } & Pick<ContentProps, "read" | "onFail">) {
  const bytes = useBytes(url, read, onFail);
  return bytes ? (
    <Suspense fallback={<Loading />}>
      <PdfView bytes={bytes} name={name} scale={scale} onFail={onFail} />
    </Suspense>
  ) : (
    <Loading />
  );
}

// The bytes come from where the file is stored to the browser, and never through anvil.
export function FileContent({ file, link, read, sizeOf, zoom, onZoomBy, onPan, onFail }: ContentProps) {
  // New links arrive while it is open, and it does not load again for them.
  const [{ url }] = useState(link);
  const { name, kind, size } = file;
  switch (kind) {
    case "image":
      return <Picture url={url} name={name} zoom={zoom} onZoomBy={onZoomBy} onPan={onPan} onFail={onFail} />;
    case "text":
    case "markdown":
      return <Text url={url} file={file} read={read} sizeOf={sizeOf} onFail={onFail} />;
    case "pdf":
      return <Pdf url={url} name={name} scale={zoom.scale} read={read} onFail={onFail} />;
    case "html":
      // It comes from the address of the storage, and the empty sandbox takes scripts, forms and its origin from it.
      return <iframe src={url} title={name} sandbox="" referrerPolicy="no-referrer" className="size-full border-0" style={{ colorScheme: "light", background: "Canvas" }} />;
    case "video":
      return <video src={url} aria-label={name} controls playsInline preload="metadata" onError={onFail} className="m-auto max-h-full max-w-full" />;
    default:
      return (
        <div className="grid place-content-center justify-items-center gap-3 p-6 text-center text-sm">
          <File aria-hidden className="size-8 text-muted-foreground" />
          <p className="wrap-anywhere">
            <strong>{name}</strong>, {sizeOf(size)}
          </p>
          <p className="text-muted-foreground">There is no preview for this kind of file.</p>
          <Button asChild variant="primary">
            <a href={link.download} download>
              <Download aria-hidden />
              Download
            </a>
          </Button>
        </div>
      );
  }
}
