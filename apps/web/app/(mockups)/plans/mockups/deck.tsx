"use client";

import { UndoBar } from "@anvil/ui/undo";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ThreadView } from "@/app/(app)/threads/[id]/load";
import { read } from "@/app/(app)/ask";
import { useLook } from "@/app/(app)/look";
import type { Flow } from "@/app/(app)/plans/mockups/flow";
import type { RunView } from "@/lib/recipes/view";
import type { Item, Tone, World } from "./items";

const UNDO_MS = 10_000;

// What the four proposals share: which item is open, and which were put away. Putting away only happens in this page.
export function useDeck(world: World) {
  const [away, setAway] = useState<ReadonlySet<string>>(new Set());
  const [moved, setMoved] = useState<{ text: string; undo: () => void } | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const from = useRef<Element | null>(null);

  const items = useMemo(() => world.items.map((item): Item => (away.has(item.id) ? { ...item, tone: "quiet" } : item)), [world.items, away]);
  const chosen = items.find(({ id }) => id === picked) ?? null;

  useEffect(() => {
    if (!moved) return;
    const timer = setTimeout(() => setMoved(null), UNDO_MS);
    return () => clearTimeout(timer);
  }, [moved]);

  const choose = useCallback((item: Item) => {
    from.current = document.activeElement;
    setPicked(item.id);
  }, []);
  const close = useCallback(() => {
    setPicked(null);
    // What opened it may have moved away meanwhile.
    requestAnimationFrame(() => from.current instanceof HTMLElement && from.current.isConnected && from.current.focus());
  }, []);
  const settle = useCallback((item: Item) => {
    setAway((before) => new Set([...before, item.id]));
    setMoved({
      text: `Out of the way: ${item.title}`,
      undo: () => {
        setAway((before) => new Set([...before].filter((id) => id !== item.id)));
        setMoved(null);
      },
    });
  }, []);

  useFresh(!world.recorded);
  const of = (tone: Tone) => items.filter((item) => item.tone === tone);
  // Of a project, or of all of them. Many quiet ones are only counted.
  const quiet = (project?: string) =>
    world.projects.reduce((total, { name, quiet: count }) => total + (project === undefined || name === project ? count : 0), 0) +
    items.filter(({ id, project: own }) => away.has(id) && (project === undefined || own === project)).length;
  return { world, items, of, quiet, chosen, choose, close, settle, undo: <UndoBar done={moved} className="absolute inset-x-4 bottom-4 z-30 desk:left-auto desk:w-96" /> };
}

export type Deck = ReturnType<typeof useDeck>;

// Asks for the page again when a thread or a flow of the person changed.
function useFresh(live: boolean) {
  const router = useRouter();
  const marks = useRef<string | null>(null);
  useLook(live ? {
    ask: () => ({}),
    hear: (look, asked) => {
      if (!look || !asked.marks) return;
      const now = `${look.threads} ${look.runs}`;
      if (marks.current && marks.current !== now) router.refresh();
      marks.current = now;
    },
  } : null);
}

const lastWords = ({ messages }: ThreadView) =>
  messages.filter(({ role }) => role === "assistant").flatMap(({ parts }) => parts.flatMap((part) => (part.type === "text" ? part.text : []))).at(-1) ?? null;
const flowOf = ({ steps, ...run }: RunView): Flow => ({ ...run, steps: steps.map((step) => ({ ...step, cameBack: Boolean(step.sentBack) })) });

// What the page left out of an item, asked for when the item is opened.
export function useWhole(item: Item, recorded: boolean) {
  const [found, setFound] = useState<{ id: string; said?: string | null; flow?: Flow | null; missing?: boolean }>({ id: item.id });
  const thread = !recorded && item.thread && item.thread.said === null ? item.thread.id : null;
  const run = !recorded && item.run && item.run.flow === null ? item.run.id : null;
  useEffect(() => {
    if (!thread && !run) return;
    let left = false;
    void Promise.all([thread && read<ThreadView>(`/api/threads/${thread}`), run && read<RunView>(`/api/recipes/${run}`)]).then(([said, flow]) => {
      if (left) return;
      setFound({
        id: item.id,
        said: said && said.data ? lastWords(said.data) : null,
        flow: flow && flow.data ? flowOf(flow.data) : null,
        missing: Boolean((thread && !(said && said.data)) || (run && !(flow && flow.data))),
      });
    });
    return () => void (left = true);
  }, [thread, run, item.id]);
  const own = found.id === item.id ? found : undefined;
  return {
    said: item.thread?.said ?? own?.said ?? null,
    flow: item.run?.flow ?? own?.flow ?? null,
    loading: Boolean(thread || run) && own?.said === undefined && own?.flow === undefined,
    missing: own?.missing ?? false,
  };
}
