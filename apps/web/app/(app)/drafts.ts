"use client";

import { useCallback, useSyncExternalStore } from "react";

const KEY = "anvil.drafts";
const listeners = new Set<() => void>();
let drafts: Record<string, string> | undefined;

function all() {
  if (drafts) return drafts;
  try {
    drafts = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, string>;
  } catch {
    drafts = {};
  }
  return drafts;
}

function subscribe(changed: () => void) {
  listeners.add(changed);
  return () => listeners.delete(changed);
}

// What was written and not sent stays in this browser, one text for each place to write.
export function useDraft(place: string) {
  const text = useSyncExternalStore(subscribe, () => all()[place] ?? "", () => "");
  const change = useCallback(
    (next: (text: string) => string) => {
      const { [place]: before = "", ...others } = all();
      const after = next(before);
      drafts = after ? { ...others, [place]: after } : others;
      try {
        localStorage.setItem(KEY, JSON.stringify(drafts));
      } catch {
        // It is still kept until the page closes.
      }
      listeners.forEach((changed) => changed());
    },
    [place],
  );
  return [text, change] as const;
}
