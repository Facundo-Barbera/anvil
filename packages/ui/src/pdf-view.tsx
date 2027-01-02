"use client";

// The build for browsers that are a few years old, which phones often have.
import { getDocument, GlobalWorkerOptions, TextLayer, type PDFDocumentProxy, type PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from "react";

GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url).toString();

// Phones draw nothing at all on a canvas with more points than this.
const MOST_POINTS = 16_000_000;
const PINCH_MS = 150;
// About the shape of a page, until its own is known.
const SHAPE = 1.4;

// Draws one page when it comes near, as sharp as the screen, with its text over it to select and to be read aloud.
function Page({ pdf, number, width, box }: { pdf: PDFDocumentProxy; number: number; width: number; box: RefObject<HTMLDivElement | null> }) {
  const place = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<PDFPageProxy | null>(null);
  const [near, setNear] = useState(number === 1);
  const natural = page?.getViewport({ scale: 1 });
  const height = Math.round(width * (natural ? natural.height / natural.width : SHAPE));

  useEffect(() => {
    const watch = new IntersectionObserver(([{ isIntersecting }]) => setNear(isIntersecting), { root: box.current, rootMargin: "100% 0px" });
    watch.observe(place.current!);
    return () => watch.disconnect();
  }, [box]);
  useEffect(() => {
    if (near && !page) void pdf.getPage(number).then(setPage, () => {});
  }, [near, page, pdf, number]);

  useEffect(() => {
    if (!page || !near) return;
    const scale = width / page.getViewport({ scale: 1 }).width;
    const viewport = page.getViewport({ scale });
    const sharp = Math.min(devicePixelRatio, Math.sqrt(MOST_POINTS / (viewport.width * viewport.height)));
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width * sharp);
    canvas.height = Math.floor(viewport.height * sharp);
    canvas.className = "size-full";
    let drawing: ReturnType<PDFPageProxy["render"]> | undefined;
    // While two fingers move, the page only stretches.
    const timer = setTimeout(async () => {
      drawing = page.render({ canvas, viewport, transform: [sharp, 0, 0, sharp, 0, 0] });
      const container = document.createElement("div");
      const text = new TextLayer({ textContentSource: page.streamTextContent(), container, viewport });
      try {
        await Promise.all([drawing.promise, text.render()]);
      } catch {
        // Another size took its place.
        return;
      }
      picture.current?.replaceChildren(canvas);
      words.current?.replaceChildren(...container.childNodes);
      words.current?.style.setProperty("--total-scale-factor", String(scale));
    }, PINCH_MS);
    return () => {
      clearTimeout(timer);
      drawing?.cancel();
    };
  }, [page, near, width]);

  return (
    <div ref={place} role="group" aria-label={`Page ${number} of ${pdf.numPages}`} style={{ width, height, background: "white" }} className="relative mx-auto shadow-raised">
      <div ref={picture} aria-hidden className="size-full" />
      <div ref={words} className="pdf-text" />
    </div>
  );
}

export default function PdfView({ bytes, name, scale, onFail }: { bytes: ArrayBuffer; name: string; scale: number; onFail: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [room, setRoom] = useState(0);
  const fail = useEffectEvent(onFail);

  useEffect(() => {
    let left = false;
    // It takes the bytes away with it, so it gets its own.
    const loading = getDocument({ data: bytes.slice(0) });
    loading.promise.then((loaded) => left || setPdf(loaded), () => left || fail());
    return () => {
      left = true;
      void loading.destroy();
    };
  }, [bytes]);
  useEffect(() => {
    const watch = new ResizeObserver(([{ contentRect }]) => setRoom(contentRect.width));
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, []);

  // What is in the middle stays there when the pages grow.
  const drawn = useRef(scale);
  useLayoutEffect(() => {
    const element = box.current!;
    const grown = scale / drawn.current;
    drawn.current = scale;
    element.scrollTop = (element.scrollTop + element.clientHeight / 2) * grown - element.clientHeight / 2;
    element.scrollLeft = (element.scrollLeft + element.clientWidth / 2) * grown - element.clientWidth / 2;
  }, [scale]);

  const width = Math.round(Math.min(room, 960) * scale);
  return (
    <div ref={box} role="group" aria-label={`Pages of ${name}`} tabIndex={0} className="touch-pan-x touch-pan-y overflow-auto overscroll-contain bg-muted p-4 outline-offset-[-2px] phone:p-2">
      {pdf && room > 0 ? (
        <div className="grid w-max min-w-full gap-4">
          {Array.from({ length: pdf.numPages }, (_, index) => (
            <Page key={index} pdf={pdf} number={index + 1} width={width} box={box} />
          ))}
        </div>
      ) : (
        <p role="status" className="p-6 text-center text-sm text-muted-foreground">
          Loading the pages
        </p>
      )}
    </div>
  );
}
