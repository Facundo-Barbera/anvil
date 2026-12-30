"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ThreadSummary } from "@/lib/delegation/sources";
import type { ActionResult } from "./action-dialog";
import type { ThreadView } from "./threads/[id]/load";

const LIST_MS = 10_000;
const RECENT = 8;
const AT_ONCE = 4;

export type Change = Partial<ThreadView["thread"]>;

type Store = {
  threads: ThreadSummary[];
  // A thread that does not exist is null, and one that was not loaded yet is missing.
  views: Record<string, ThreadView | null>;
  load: (id: string) => Promise<void>;
  refresh: () => Promise<void>;
  add: (thread: ThreadSummary) => void;
  act: (id: string, change: Change, work: () => Promise<ActionResult>) => Promise<ActionResult>;
};

const Context = createContext<Store | null>(null);

export function useThreads() {
  const store = useContext(Context);
  if (!store) throw new Error("There is no thread store here");
  return store;
}

async function read<T>(path: string): Promise<{ data: T | null } | null> {
  const response = await fetch(path, { cache: "no-store" }).catch(() => null);
  // The session ended, and the server knows where to go from here.
  if (response?.redirected || response?.status === 401) location.reload();
  if (response?.status === 404) return { data: null };
  const data = response?.ok ? await response.json().catch(() => null) : null;
  return data && { data };
}

// Keeps the threads in the browser, so that opening one never waits for the server.
export function ThreadStore({ initial, children }: { initial: ThreadSummary[]; children: ReactNode }) {
  const [threads, setThreads] = useState(initial);
  const [views, setViews] = useState<Store["views"]>({});
  const loading = useRef(new Map<string, Promise<void>>());
  // An answer that was asked for before the last change made here is older than what is shown.
  const changes = useRef(0);
  const acting = useRef(0);

  const load = useCallback((id: string) => {
    const under = loading.current.get(id);
    if (under) return under;
    const work = read<ThreadView>(`/api/threads/${encodeURIComponent(id)}`)
      .then((answer) => {
        if (answer && loading.current.get(id) === work) setViews((current) => ({ ...current, [id]: answer.data }));
      })
      .finally(() => {
        if (loading.current.get(id) === work) loading.current.delete(id);
      });
    loading.current.set(id, work);
    return work;
  }, []);

  const refresh = useCallback(async () => {
    const asked = changes.current;
    const answer = await read<ThreadSummary[]>("/api/threads");
    if (answer?.data && asked === changes.current && !acting.current) setThreads(answer.data);
  }, []);

  const act = useCallback<Store["act"]>(
    async (id, change, work) => {
      changes.current += 1;
      acting.current += 1;
      const done = work().catch(() => ({ error: "anvil could not be reached. Try again." }));
      // Until the action ends, a load of this thread would bring back what it is changing.
      loading.current.set(id, done.then(() => undefined));
      setThreads((current) => current.map((thread) => (thread.id === id ? { ...thread, ...change } : thread)));
      setViews((current) => {
        const view = current[id];
        return view ? { ...current, [id]: { ...view, thread: { ...view.thread, ...change } } } : current;
      });
      const result = await done;
      changes.current += 1;
      acting.current -= 1;
      loading.current.delete(id);
      await Promise.all([load(id), refresh()]);
      return result;
    },
    [load, refresh],
  );

  const add = useCallback((thread: ThreadSummary) => {
    changes.current += 1;
    setThreads((current) => [thread, ...current]);
  }, []);

  useEffect(() => {
    const look = () => {
      if (!document.hidden) void refresh();
    };
    const timer = setInterval(look, LIST_MS);
    document.addEventListener("visibilitychange", look);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, [refresh]);

  // The most recent threads are ready before they are opened.
  useEffect(() => {
    void (async () => {
      for (let from = 0; from < RECENT; from += AT_ONCE) {
        await Promise.all(initial.slice(from, Math.min(from + AT_ONCE, RECENT)).map(({ id }) => load(id)));
      }
    })();
    // Only what the page came with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A kept thread that moved on is loaded again.
  useEffect(() => {
    for (const { id, updatedAt } of threads) {
      const view = views[id];
      if (view && view.thread.updatedAt < updatedAt) void load(id);
    }
  }, [threads, views, load]);

  const store = useMemo(
    () => ({ threads, views, load, refresh, add, act }),
    [threads, views, load, refresh, add, act],
  );
  return <Context.Provider value={store}>{children}</Context.Provider>;
}
