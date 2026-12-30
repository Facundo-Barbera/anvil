"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ThreadSummary } from "@/lib/delegation/sources";
import type { Placing } from "@/lib/threads/types";
import type { ActionResult } from "./action-dialog";
import { errand, leftErrands, post, read, readSurely, run, takeBack } from "./ask";
import type { ThreadView } from "./threads/[id]/load";
import { changeOf, whereItWas, wordsOf } from "./threads/place";
import { viewOf, type Starting } from "./threads/starting";
import { deliver, type Written } from "./threads/thread-composer";

const LIST_MS = 10_000;
const RECENT = 8;
const AT_ONCE = 4;
const UNDO_MS = 10_000;

export type Change = Partial<ThreadView["thread"]>;

type Store = {
  threads: ThreadSummary[];
  // A thread that does not exist is null, and one that was not loaded yet is missing.
  views: Record<string, ThreadView | null>;
  // Begins a thread. It is there at once, and what is asked of it meanwhile follows when anvil has it.
  start: (id: string, written: Written, project: Pick<Starting, "projectId" | "projectName">) => void;
  // Why a thread could not begin, and how to try it again or take back what was written.
  refused: Record<string, { error: string; again: () => void; takeBack: () => string }>;
  load: (id: string) => Promise<void>;
  refresh: () => Promise<void>;
  act: (id: string, change: Change, work: () => Promise<ActionResult>) => Promise<ActionResult>;
  // Moves a thread in the list, and offers to take that back.
  put: (thread: ThreadSummary, placing: Placing) => void;
  moved: { text: string; undo?: () => void } | null;
  // The owner has this version of a thread on the screen.
  see: (id: string, version: number) => void;
  // The threads that checks of anvil made. They are not there until somebody asks for them.
  rehearsals: "left out" | "asked" | "here";
  showRehearsals: () => void;
};

const Context = createContext<Store | null>(null);

const olderThan = (one: ThreadSummary, other: ThreadSummary) => Date.parse(one.updatedAt) < Date.parse(other.updatedAt);

// A thread that was loaded is often newer than the list, so its row says the same as its page.
function withThread(list: ThreadSummary[], thread: ThreadSummary) {
  const known = list.find(({ id }) => id === thread.id);
  if (!known) return [thread, ...list];
  return olderThan(thread, known) ? list : list.map((item) => (item === known ? { ...known, ...summaryOf(thread) } : item));
}

const summaryOf = ({ version, place, unread, pinned, settledAt, settledBecause, snoozedUntil, lastAt, state, stopped, noRoom, waitingFor, updatedAt, latestPlan, planApproved, notPushed, turns, silentMs, startSeconds, longTask }: ThreadSummary) => ({
  version, place, unread, pinned, settledAt, settledBecause, snoozedUntil, lastAt, state, stopped, noRoom, waitingFor, updatedAt, latestPlan, planApproved, notPushed, turns, silentMs, startSeconds, longTask,
});

const without = <Kept,>(all: Record<string, Kept>, id: string) =>
  Object.fromEntries(Object.entries(all).filter(([other]) => other !== id));

export function useThreads() {
  const store = useContext(Context);
  if (!store) throw new Error("There is no thread store here");
  return store;
}

// Keeps the threads in the browser, so that opening one never waits for the server.
export function ThreadStore({ initial, children }: { initial: ThreadSummary[]; children: ReactNode }) {
  const [known, setThreads] = useState(initial);
  const [loaded, setViews] = useState<Store["views"]>({});
  // Threads that were sent from here. What anvil says about them takes their place.
  const [starting, setStarting] = useState<Record<string, ThreadView>>({});
  const [refused, setRefused] = useState<Store["refused"]>({});
  // What is asked of a thread happens in the order it was asked, and after the thread exists.
  const lines = useRef(new Map<string, Promise<unknown>>());
  const loading = useRef(new Map<string, Promise<void>>());
  // An answer that was asked for before the last change made here is older than what is shown.
  const changes = useRef(0);
  const acting = useRef(new Map<string, number>());
  const [moved, setMoved] = useState<Store["moved"]>(null);
  const [rehearsals, setRehearsals] = useState<Store["rehearsals"]>("left out");
  const withRehearsals = useRef(false);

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

  const refresh = useCallback(async () => {
    const asked = changes.current;
    const all = withRehearsals.current;
    const answer = await read<ThreadSummary[]>(all ? "/api/threads?rehearsals" : "/api/threads");
    const { data } = answer ?? {};
    if (!data || asked !== changes.current || all !== withRehearsals.current) return;
    if (all) setRehearsals("here");
    setThreads((current) => {
      const known = new Map(current.map((thread) => [thread.id, thread]));
      return data.map((thread) => {
        const shown = known.get(thread.id);
        return shown && (acting.current.has(thread.id) || olderThan(thread, shown)) ? shown : thread;
      });
    });
  }, []);

  const inLine = useCallback(<Result,>(id: string, work: () => Promise<Result>) => {
    const mine = (lines.current.get(id) ?? Promise.resolve()).then(work);
    lines.current.set(id, mine.catch(() => {}));
    return mine;
  }, []);

  // Until `work` ends, a load of this thread would bring back what it is changing.
  const holdLoads = useCallback(
    async (id: string, work: Promise<unknown>) => {
      const guard = work.then(() => undefined);
      loading.current.set(id, guard);
      await guard;
      if (loading.current.get(id) === guard) {
        loading.current.delete(id);
        await Promise.all([load(id), refresh()]);
      }
      // Something newer is under way, and it loads the thread when it ends.
      for (let under = loading.current.get(id); under; under = loading.current.get(id)) await under;
    },
    [load, refresh],
  );

  // Shows a change that anvil does not know yet. No list takes it back until the answer is there.
  const change = useCallback((id: string, change: Change, answered: Promise<unknown>) => {
    changes.current += 1;
    acting.current.set(id, (acting.current.get(id) ?? 0) + 1);
    const changed = (view: ThreadView) => ({ ...view, thread: { ...view.thread, ...change } });
    setThreads((current) => current.map((thread) => (thread.id === id ? { ...thread, ...change } : thread)));
    setViews((current) => (current[id] ? { ...current, [id]: changed(current[id]) } : current));
    setStarting((current) => (current[id] ? { ...current, [id]: changed(current[id]) } : current));
    return answered.finally(() => {
      changes.current += 1;
      const left = (acting.current.get(id) ?? 1) - 1;
      if (left) acting.current.set(id, left);
      else acting.current.delete(id);
    });
  }, []);

  const act = useCallback<Store["act"]>(
    async (id, shown, work) => {
      const done = inLine(id, () => work().catch(() => ({ error: "anvil could not be reached. Try again." })));
      await holdLoads(id, change(id, shown, done));
      return done;
    },
    [inLine, change, holdLoads],
  );

  const put = useCallback<Store["put"]>(
    (thread, placing) => {
      const move = (from: ThreadSummary, place: Placing) =>
        void act(from.id, changeOf(from, place), errand(from.id, { action: "place", place })).then(({ error }) => {
          if (error) setMoved({ text: error });
        });
      move(thread, placing);
      setMoved({
        text: wordsOf(placing),
        undo: () => {
          move({ ...thread, ...changeOf(thread, placing) }, whereItWas(thread));
          setMoved(null);
        },
      });
    },
    [act],
  );

  useEffect(() => {
    if (!moved) return;
    const timer = setTimeout(() => setMoved(null), UNDO_MS);
    return () => clearTimeout(timer);
  }, [moved]);

  // It is said again with the next look if it does not arrive.
  const see = useCallback<Store["see"]>(
    (id, version) => void change(id, { unread: false }, post(`/api/threads/${encodeURIComponent(id)}`, { action: "place", place: { read: version } })),
    [change],
  );

  const showRehearsals = useCallback(() => {
    if (withRehearsals.current) return;
    withRehearsals.current = true;
    setRehearsals("asked");
    void refresh();
  }, [refresh]);

  const drop = useCallback((id: string) => {
    setRefused((current) => without(current, id));
    setStarting((current) => without(current, id));
    for (const { current } of [lines, loading, acting]) current.delete(id);
    return takeBack(id);
  }, []);

  const begin = useCallback(
    (id: string, first: Starting, work: () => Promise<ActionResult>) => {
      setStarting((current) => ({ ...current, [id]: viewOf(id, first) }));
      const say = (state: "queued" | "failed") =>
        setStarting((current) => ({ ...current, [id]: { ...current[id], thread: { ...current[id].thread, state } } }));
      const made = inLine(id, async () => {
        for (;;) {
          const { error } = await work().catch(() => ({ error: "anvil could not be reached. Try again." }));
          if (!error) return;
          // What was asked after it waits here too, and nothing of it is lost.
          say("failed");
          await new Promise<void>((again) => setRefused((current) => ({ ...current, [id]: { error, again, takeBack: () => drop(id) } })));
          setRefused((current) => without(current, id));
          say("queued");
        }
      });
      void holdLoads(id, made);
    },
    [inLine, holdLoads, drop],
  );

  const start = useCallback<Store["start"]>(
    (id, written, project) =>
      begin(id, { ...written, ...project }, deliver(written, (draft) =>
        errand(id, { action: "start", id, ...draft, projectId: project.projectId ?? undefined, projectName: project.projectName }, id),
      )),
    [begin],
  );

  // A page that closed too early left these behind.
  useEffect(() => {
    void Promise.resolve(leftErrands()).then((errands) => {
      for (const left of errands) {
        const { action, attachments, ...body } = left.body as { action: string; attachments: Starting["files"] } & Omit<Starting, "files">;
        const thread = initial.find(({ id }) => id === left.thread);
        if (action === "place") void act(left.thread, thread ? changeOf(thread, left.body.place as Placing) : {}, () => run(left));
        else if (action !== "start") void act(left.thread, {}, () => run(left));
        else begin(left.thread, { ...body, projectId: body.projectId ?? null, files: attachments }, () => run(left));
      }
    });
    // Only what was there when the page opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const threads = useMemo(() => {
    const listed = new Set(known.map(({ id }) => id));
    const unlisted = Object.values(starting).flatMap(({ thread }) => (listed.has(thread.id) ? [] : [thread]));
    return unlisted.length ? [...unlisted.reverse(), ...known] : known;
  }, [known, starting]);
  const views = useMemo(() => ({ ...starting, ...loaded }), [starting, loaded]);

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
    const waiting = initial.filter(({ place }) => place === "current").slice(0, RECENT);
    const next = async () => {
      for (let thread = waiting.shift(); thread; thread = waiting.shift()) await load(thread.id);
    };
    for (let place = 0; place < AT_ONCE; place += 1) void next();
    // Only what the page came with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A kept thread that moved on is loaded again.
  useEffect(() => {
    for (const { id, updatedAt } of known) {
      const view = loaded[id];
      if (view && view.thread.updatedAt < updatedAt) void load(id);
    }
  }, [known, loaded, load]);

  const store = useMemo(
    () => ({ threads, views, start, refused, load, refresh, act, put, moved, see, rehearsals, showRehearsals }),
    [threads, views, start, refused, load, refresh, act, put, moved, see, rehearsals, showRehearsals],
  );
  return <Context.Provider value={store}>{children}</Context.Provider>;
}
