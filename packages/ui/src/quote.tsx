"use client";

import { MessageSquarePlus, TextQuote } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "./components/ui/button";

// Put these on what can be quoted.
export const quotable = { "data-quotable": "" };

type Found = { text: string; from: Element; left: number; top: number };

const WIDTH = 112;
const HEIGHT = 44;
// Until a selection rests, so that the button does not run after the pointer.
const REST_MS = 150;

const areaOf = (node: Node | null) => (node instanceof Element ? node : node?.parentElement)?.closest("[data-quotable]");

function find(): Found | null {
  const selection = getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const text = selection.toString().trim();
  const from = areaOf(selection.anchorNode);
  if (!text || !from || areaOf(selection.focusNode) !== from) return null;
  const { left, right, top, bottom } = selection.getRangeAt(0).getBoundingClientRect();
  if (bottom < 0 || top > innerHeight) return null;
  // Below the text, where a phone has no menu of its own, but past its handles.
  const gap = matchMedia("(pointer: coarse)").matches ? 28 : 8;
  const fits = bottom + gap + HEIGHT < innerHeight;
  return {
    text,
    from,
    left: Math.min(Math.max((left + right) / 2 - WIDTH / 2, 8), innerWidth - WIDTH - 8),
    top: fits ? bottom + gap : Math.max(top - HEIGHT, 8),
  };
}

// Offers to quote the text that somebody selected. With comment, the quote starts one.
export function QuoteButton({ onQuote, comment }: { onQuote: (text: string, from: Element) => void; comment?: boolean }) {
  const [found, setFound] = useState<Found | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let pressed = false;
    const look = () => {
      clearTimeout(timer);
      timer = setTimeout(() => !pressed && setFound(find()), REST_MS);
    };
    const press = ({ pointerType }: PointerEvent) => void (pressed = pointerType === "mouse");
    const release = () => {
      pressed = false;
      look();
    };
    const move = () => setFound((now) => now && find());
    // What was selected before the page could listen.
    look();
    document.addEventListener("selectionchange", look);
    addEventListener("pointerdown", press, true);
    addEventListener("pointerup", release, true);
    addEventListener("pointercancel", release, true);
    addEventListener("scroll", move, true);
    addEventListener("resize", move);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("selectionchange", look);
      removeEventListener("pointerdown", press, true);
      removeEventListener("pointerup", release, true);
      removeEventListener("pointercancel", release, true);
      removeEventListener("scroll", move, true);
      removeEventListener("resize", move);
    };
  }, []);

  if (!found) return null;
  return createPortal(
    <Button variant="secondary"
      style={{ left: found.left, top: found.top }}
      className="fixed z-30 bg-card shadow-floating hover:not-disabled:bg-accent"
      // The selection stays while it is pressed.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        onQuote(found.text, found.from);
        getSelection()?.removeAllRanges();
        setFound(null);
      }}
    >
      {comment ? <MessageSquarePlus aria-hidden /> : <TextQuote aria-hidden />}
      {comment ? "Comment" : "Quote"}
    </Button>,
    document.body,
  );
}
