"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Offered, RunSummary, RunView, StartOptions } from "@/lib/recipes/view";
import { isOpen } from "@/lib/recipes/steps";
import { shortTitle } from "@/lib/threads/title";
import type { ActionResult } from "./action-dialog";
import { post, read } from "./ask";
import { useGoing } from "./going";

const LIST_MS = 10_000;
// While a run that is on the screen goes on.
const CLOSE_MS = 3_000;

export type Tab = "needs-you" | "runs" | "start";
export type Values = Record<string, unknown>;
type Answer = { wait: string; choice: string; note?: string; shown?: string };
type Starting = { recipe: Offered; projectId: string; projectName: string; inputs: Values; asked: string };

type Store = {
  // Null until they were loaded once.
  runs: RunSummary[] | null;
  // The last time anvil was asked, it did not answer.
  stale: boolean;
  views: Record<string, RunView | null>;
  // How many answers and decisions wait for the person.
  owed: number;
  // What the person chose to look at, or nothing yet.
  tab: Tab | null;
  setTab: (tab: Tab) => void;
  refresh: () => Promise<void>;
  load: (id: string) => Promise<void>;
  answer: (run: string, answer: Answer) => Promise<ActionResult>;
  cancel: (run: string) => Promise<ActionResult>;
  start: (starting: Starting) => string;
  // Why a run could not start.
  refused: Record<string, string>;
  options: StartOptions | null;
  loadOptions: () => Promise<void>;
  turn: (projectId: string, recipe: string, on: boolean) => Promise<ActionResult>;
  // What was written in the form of a recipe and not started yet.
  forms: Record<string, Values>;
  write: (form: string, values: Values) => void;
};

const Context = createContext<Store | null>(null);

export function useRuns() {
  const store = useContext(Context);
  if (!store) throw new Error("There is no run store here");
  return store;
}

const without = <Kept,>(all: Record<string, Kept>, id: string) => Object.fromEntries(Object.entries(all).filter(([other]) => other !== id));
const errorOf = (answer: Awaited<ReturnType<typeof post>>): ActionResult => ("error" in answer ? { error: answer.error } : {});
const keyOf = (run: string, wait: string) => `${run} ${wait}`;

// What there is to see of a run that anvil did not store yet.
function viewOf(id: string, { recipe, projectName, asked }: Starting): RunView {
  const now = new Date().toISOString();
  return {
    id,
    recipe: recipe.name,
    version: recipe.version,
    flow: recipe.title,
    title: shortTitle(asked),
    asked,
    state: "queued",
    projectName,
    repository: null,
    by: "you",
    createdAt: now,
    updatedAt: now,
    now: [],
    failure: null,
    asks: [],
    plans: [],
    steps: recipe.steps.map((group) =>
      group.map(({ id: step, label }) => ({
        id: step, label, state: "pending", startedAt: null, endedAt: null, threadId: null, planOf: null,
        pictures: [], commit: null, pullRequest: null, checks: [], answer: null, cost: null,
      })),
    ),
    cost: 0,
  };
}

// Keeps the runs in the browser, so that opening one and answering it never wait for the server.
export function RunStore({ children }: { children: ReactNode }) {
  const { path } = useGoing();
  const [known, setKnown] = useState<RunSummary[] | null>(null);
  const [loaded, setLoaded] = useState<Store["views"]>({});
  const [starting, setStarting] = useState<Record<string, RunView>>({});
  const [refused, setRefused] = useState<Store["refused"]>({});
  // What was answered and canceled here shows at once, whatever an older answer of anvil still says.
  const [answered, setAnswered] = useState<Record<string, true>>({});
  const [canceled, setCanceled] = useState<Record<string, true>>({});
  const [stale, setStale] = useState(false);
  const [tab, setTab] = useState<Tab | null>(null);
  const [options, setOptions] = useState<StartOptions | null>(null);
  const [forms, setForms] = useState<Store["forms"]>({});
  const unstored = useRef(new Set<string>());
  // Answers can arrive in another order than they were asked for. Only the newest counts.
  const asked = useRef(new Map<string, number>());
  const newest = useCallback((what: string) => {
    const mine = (asked.current.get(what) ?? 0) + 1;
    asked.current.set(what, mine);
    return () => asked.current.get(what) === mine;
  }, []);

  const refresh = useCallback(async () => {
    const isNewest = newest("list");
    const answer = await read<RunSummary[]>("/api/recipes");
    if (!isNewest()) return;
    setStale(!answer?.data);
    if (answer?.data) setKnown(answer.data);
  }, [newest]);

  const load = useCallback(
    async (id: string) => {
      if (unstored.current.has(id)) return;
      const isNewest = newest(id);
      const answer = await read<RunView>(`/api/recipes/${encodeURIComponent(id)}`);
      if (!isNewest()) return;
      setStale(!answer);
      if (answer) setLoaded((current) => ({ ...current, [id]: answer.data }));
    },
    [newest],
  );

  const change = useCallback(
    async (id: string, body: unknown): Promise<ActionResult> => {
      const result = errorOf(await post(`/api/recipes/${encodeURIComponent(id)}`, body));
      void Promise.all([refresh(), load(id)]);
      return result;
    },
    [refresh, load],
  );

  const answer = useCallback<Store["answer"]>(
    async (run, given) => {
      const key = keyOf(run, given.wait);
      setAnswered((current) => ({ ...current, [key]: true }));
      const result = await change(run, { action: "answer", ...given });
      if (result.error) setAnswered((current) => without(current, key));
      return result;
    },
    [change],
  );

  const cancel = useCallback<Store["cancel"]>(
    async (run) => {
      setCanceled((current) => ({ ...current, [run]: true }));
      const result = await change(run, { action: "cancel" });
      if (result.error) setCanceled((current) => without(current, run));
      return result;
    },
    [change],
  );

  const turning = useRef<Promise<unknown>>(Promise.resolve());
  const start = useCallback<Store["start"]>(
    (what) => {
      const id = `run_${crypto.randomUUID().replaceAll("-", "")}`;
      const { recipe, projectId, inputs } = what;
      unstored.current.add(id);
      setStarting((current) => ({ ...current, [id]: viewOf(id, what) }));
      // A recipe that was turned on a moment ago has to be on before it can start.
      void turning.current.then(async () => {
        const { error } = errorOf(await post("/api/recipes", { action: "start", id, projectId, recipe: recipe.name, inputs }));
        if (error) return setRefused((current) => ({ ...current, [id]: error }));
        unstored.current.delete(id);
        setForms((current) => without(current, `${projectId} ${recipe.name}`));
        await Promise.all([load(id), refresh()]);
      });
      return id;
    },
    [load, refresh],
  );

  const loadOptions = useCallback(async () => {
    const isNewest = newest("options");
    const found = await read<StartOptions>("/api/recipes/start");
    if (!isNewest()) return;
    setStale(!found?.data);
    if (found?.data) setOptions(found.data);
  }, [newest]);

  const turn = useCallback<Store["turn"]>(
    async (projectId, recipe, on) => {
      // Seen at once. What was asked for before this is older than it, and what anvil says next is final.
      newest("options");
      setOptions((current) => current && {
        ...current,
        projects: current.projects.map((project) => {
          if (project.id !== projectId) return project;
          const others = without(project.active, recipe);
          return { ...project, active: on ? { ...others, [recipe]: {} } : others };
        }),
      });
      // One after the other, so that the last press is the one that counts.
      const turned = turning.current.then(() => post("/api/recipes", { action: "turn", projectId, recipe, on }));
      turning.current = turned;
      const result = errorOf(await turned);
      void loadOptions();
      return result;
    },
    [loadOptions, newest],
  );

  const write = useCallback((form: string, values: Values) => setForms((current) => ({ ...current, [form]: values })), []);

  const shown = useCallback(
    <Run extends RunSummary>(run: Run): Run => {
      const ends = canceled[run.id] && isOpen(run);
      const asks = ends ? [] : run.asks.filter(({ wait }) => !answered[keyOf(run.id, wait)]);
      return {
        ...run,
        asks,
        ...(ends && { state: "canceled", now: [], plans: [] }),
        ...(run.asks.length > asks.length && !asks.length && !ends && { state: "running", now: [] }),
      };
    },
    [answered, canceled],
  );

  const runs = useMemo(() => {
    const listed = new Set(known?.map(({ id }) => id));
    const unlisted = Object.values(starting).filter(({ id }) => !listed.has(id) && !refused[id]);
    return known && [...unlisted.reverse(), ...known].map(shown);
  }, [known, starting, refused, shown]);
  const views = useMemo(
    () => Object.fromEntries(Object.entries({ ...starting, ...loaded }).map(([id, view]) => [id, view && shown(view)])),
    [starting, loaded, shown],
  );
  const owed = useMemo(() => (runs ?? []).reduce((total, { asks, plans }) => total + asks.length + plans.length, 0), [runs]);

  const pace = path.startsWith("/flows") && runs?.some(isOpen) ? CLOSE_MS : LIST_MS;
  useEffect(() => {
    const look = () => {
      if (!document.hidden) void refresh();
    };
    const timer = setInterval(look, pace);
    document.addEventListener("visibilitychange", look);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, [refresh, pace]);
  // Once at the start, and again with each page.
  useEffect(() => void Promise.resolve().then(refresh), [refresh, path]);

  const store = useMemo(
    () => ({ runs, stale, views, owed, tab, setTab, refresh, load, answer, cancel, start, refused, options, loadOptions, turn, forms, write }),
    [runs, stale, views, owed, tab, refresh, load, answer, cancel, start, refused, options, loadOptions, turn, forms, write],
  );
  return <Context value={store}>{children}</Context>;
}
