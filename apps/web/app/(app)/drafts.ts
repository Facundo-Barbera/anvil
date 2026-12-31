"use client";

import type { Attachment } from "@anvil/protocol";
import { useCallback, useEffect, useSyncExternalStore } from "react";

type Change<T> = (now: T) => T;

// One value of this browser. With a name it stays there, and every open tab has the same one.
function kept<T>(empty: T, name?: string) {
  const listeners = new Set<() => void>();
  let value: T | undefined;

  function get(): T {
    if (value !== undefined) return value;
    try {
      value = name ? ((JSON.parse(localStorage.getItem(name) ?? "null") as T | null) ?? empty) : empty;
    } catch {
      value = empty;
    }
    return value;
  }

  const tell = () => listeners.forEach((changed) => changed());
  function heard({ key }: StorageEvent) {
    if (key !== name) return;
    value = undefined;
    tell();
  }

  return {
    get,
    change(next: Change<T>) {
      value = next(get());
      try {
        if (name) localStorage.setItem(name, JSON.stringify(value));
      } catch {
        // It is still kept until the page closes.
      }
      tell();
    },
    subscribe(changed: () => void) {
      if (name && !listeners.size) addEventListener("storage", heard);
      listeners.add(changed);
      return () => {
        listeners.delete(changed);
        if (name && !listeners.size) removeEventListener("storage", heard);
      };
    },
  };
}

type Places<T> = Record<string, T>;

function useAt<T>(store: ReturnType<typeof kept<Places<T>>>, place: string, empty: T) {
  const value = useSyncExternalStore(store.subscribe, () => store.get()[place] ?? empty, () => empty);
  const change = useCallback((next: Change<T>) => changeAt(store, place, empty, next), [store, place, empty]);
  return [value, change] as const;
}

// What is empty is not kept.
function changeAt<T>(store: ReturnType<typeof kept<Places<T>>>, place: string, empty: T, next: Change<T>) {
  store.change(({ [place]: before = empty, ...others }) => {
    const after = next(before);
    const isEmpty = typeof after === "object" && after !== null ? !Object.keys(after).length : !after;
    return isEmpty ? others : { ...others, [place]: after };
  });
}

const drafts = kept<Places<string>>({}, "anvil.drafts");
const stashes = kept<Places<string[]>>({}, "anvil.stash");
const wanted = kept<Places<Places<"remove" | "edit">>>({}, "anvil.wanted");
const reviews = kept<Places<Places<string>>>({}, "anvil.reviews");
const files = kept<Places<Held[]>>({});
const history = kept<{ place: string; text: string }[]>([], "anvil.sent");

// A file that was chosen here, or one that anvil has from a message that came back.
export type Held = File | Attachment;

const NO_FILES: Held[] = [];
const NO_TEXTS: string[] = [];
const NONE: Places<"remove" | "edit"> = {};
const NO_REMARKS: Places<string> = {};
// What a browser stores for a website is little, and drafts need some of it too.
const REMEMBERED = 300;

// What was written and not sent stays in this browser, one text for each place to write.
export const useDraft = (place: string) => useAt(drafts, place, "");
export const useDraftFiles = (place: string) => useAt(files, place, NO_FILES);

export const joined = (...texts: string[]) => texts.filter(Boolean).join("\n\n");

// Texts that were put away in this place, the last one at the end.
export function useStash(place: string) {
  const [texts, change] = useAt(stashes, place, NO_TEXTS);
  return { last: texts.at(-1), putAway: (text: string) => change((now) => [...now, text]), drop: () => change((now) => now.slice(0, -1)) };
}

export const remember = (place: string, text: string) => history.change((now) => [...now, { place, text }].slice(-REMEMBERED));
export const sentFrom = (place: string) => history.get().flatMap((item) => (item.place === place ? [item.text] : []));

// The messages of a thread that somebody wants back, and what for. It is kept, because the answer can take a while.
export const useWanted = (thread: string) => useAt(wanted, thread, NONE);

const quoted = (text: string) => text.split("\n").map((line) => (line.trim() ? `> ${line}` : ">")).join("\n");

export const addQuote = (text: string) => (now: string) => `${joined(now.trimEnd(), quoted(text))}\n\n`;
export const quoteInto = (place: string, text: string) => changeAt(drafts, place, "", addQuote(text));

// Where the comment on a whole plan is written.
export const reviewOf = (thread: string, version: number | null) => `review:${thread}:${version}`;

// What a review says about sections of its plan and did not send yet, by section.
export const useSectionTexts = (place: string) => useAt(reviews, place, NO_REMARKS);

// The end of what is written, a moment later, when it shows.
export function writeIn(find: () => HTMLTextAreaElement | null) {
  requestAnimationFrame(() => {
    const area = find();
    if (!area) return;
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
    area.scrollTop = area.scrollHeight;
  });
}

export const composer = () => document.querySelector<HTMLTextAreaElement>("textarea[data-composer]");

let awaited: string | null = null;

// For a place on a screen that is about to open.
export const writeNextIn = (place: string) => void (awaited = place);

export function useAwaited(place: string, find: () => HTMLTextAreaElement | null) {
  useEffect(() => {
    if (awaited !== place) return;
    awaited = null;
    writeIn(find);
    // Only when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place]);
}
