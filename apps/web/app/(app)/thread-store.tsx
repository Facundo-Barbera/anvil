"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ThreadSummary } from "@/lib/delegation/sources";
import type { ActionResult } from "./action-dialog";
import type { ThreadView } from "./threads/[id]/load";
import type { Started } from "./threads/starting-thread";

const LIST_MS = 10_000;
const RECENT = 8;
const AT_ONCE = 4;

export type Change = Partial<ThreadView["thread"]>;

type Store = {
  threads: ThreadSummary[];
  // A thread that does not exist is null, and one that was not loaded yet is missing.
  views: Record<string, ThreadView | null>;
  // What was sent to begin a thread here, to show until the thread itself was loaded.
  started: Record<string, Started>;
  begin: (id: string, started: Started) => void;
  load: (id: string) => Promise<void>;
  refresh: () => Promise<void>;
  act: (id: string, change: Change, work: () => Promise<ActionResult>) => Promise<ActionResult>;
};

const Context = createContext<Store | null>(null);

const olderThan = (one: ThreadSummary, other: ThreadSummary) => Date.parse(one.updatedAt) < Date.parse(other.updatedAt);

// A thread that was loaded is often newer than the list, so its row says the same as its page.
function withThread(list: ThreadSummary[], thread: ThreadSummary) {
  const known = list.find(({ id }) => id === thread.id);
  if (!known) return [thread, ...list];
  return olderThan(thread, known) ? list : list.map((item) => (item === known ? { ...known, ...summaryOf(thread) } : item));
}

const summaryOf = ({ state, stopped, noRoom, waitingFor, updatedAt, latestPlan, planApproved, notPushed, turns, silentMs, startSeconds, longTask }: ThreadSummary) => ({
  state, stopped, noRoom, waitingFor, updatedAt, latestPlan, planApproved, notPushed, turns, silentMs, startSeconds, longTask,
});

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

// An answer that takes this long is asked for once more, and the first one to come is used.
const SLOW_MS = 2_500;
const TRIES = 3;

// One request that fails or hangs would leave a person in front of an empty thread until the next look, 10 s later.
function readSurely<T>(path: string) {
  return new Promise<{ data: T | null } | null>((resolve) => {
    let [asked, failed] = [0, 0];
    const ask = () => {
      if (asked === TRIES) return;
      asked += 1;
      const slow = setTimeout(ask, SLOW_MS);
      void read<T>(path).then((answer) => {
        clearTimeout(slow);
        if (answer) return resolve(answer);
        failed += 1;
        if (failed === TRIES) resolve(null);
        else ask();
      });
    };
    ask();
  });
}

// Keeps the threads in the browser, so that opening one never waits for the server.
export function ThreadStore({ initial, children }: { initial: ThreadSummary[]; children: ReactNode }) {
  const [threads, setThreads] = useState(initial);
  const [views, setViews] = useState<Store["views"]>({});
  const [started, setStarted] = useState<Store["started"]>({});
  const loading = useRef(new Map<string, Promise<void>>());
  // An answer that was asked for before the last change made here is older than what is shown.
  const changes = useRef(0);
  const acting = useRef(0);

  const load = useCallback((id: string) => {
    const under = loading.current.get(id);
    if (under) return under;
    const work = readSurely<ThreadView>(`/api/threads/${encodeURIComponent(id)}`)
      .then((answer) => {
        if (!answer || loading.current.get(id) !== work) return;
        const { data } = answer;
        setViews((current) => ({ ...current, [id]: data }));
        if (data) setThreads((current) => withThread(current, data.thread));
      })
      .finally(() => {
        if (loading.current.get(id) === work) loading.current.delete(id);
      });
    loading.current.set(id, work);
    return work;
  }, []);

  const begin = useCallback((id: string, first: Started) => setStarted((current) => ({ ...current, [id]: first })), []);

  const refresh = useCallback(async () => {
    const asked = changes.current;
    const answer = await read<ThreadSummary[]>("/api/threads");
    const { data } = answer ?? {};
    if (!data || asked !== changes.current || acting.current) return;
    setThreads((current) => {
      const known = new Map(current.map((thread) => [thread.id, thread]));
      return data.map((thread) => {
        const shown = known.get(thread.id);
        return shown && olderThan(thread, shown) ? shown : thread;
      });
    });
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

  // The most recent threads are ready before they are opened. A slow one holds back only its own place, and not the ones after it.
  useEffect(() => {
    const waiting = initial.slice(0, RECENT);
    const next = async () => {
      for (let thread = waiting.shift(); thread; thread = waiting.shift()) await load(thread.id);
    };
    for (let place = 0; place < AT_ONCE; place += 1) void next();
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
    () => ({ threads, views, started, begin, load, refresh, act }),
    [threads, views, started, begin, load, refresh, act],
  );
  return <Context.Provider value={store}>{children}</Context.Provider>;
}
