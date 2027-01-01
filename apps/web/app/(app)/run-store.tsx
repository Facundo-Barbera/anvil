"use client";

import type { Agent, ModelChoice } from "@anvil/protocol";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Offered, RunSummary, RunView, StartOptions } from "@/lib/recipes/view";
import { forYou, isOpen } from "@/lib/recipes/steps";
import { shortTitle } from "@/lib/threads/title";
import type { ActionResult } from "./action-dialog";
import { LOST_READ_MS, post, read, readSurely } from "./ask";
import { useGoing } from "./going";
import { useLook } from "./look";

export type Tab = "needs-you" | "runs" | "start";
export type Values = Record<string, unknown>;
type Answer = { wait: string; choice: string; note?: string; shown?: string };
type Starting = { recipe: Offered; projectId: string; projectName: string; inputs: Values; asked: string; claudeAccountId?: string; agent: Agent; agent_model?: string; choice?: ModelChoice };

type Store = {
  // Null until they were loaded once.
  runs: RunSummary[] | null;
  // What anvil did not answer the last time it was asked: "list", "options" or the id of a run. Each has its own answer,
  // so that one that works never hides one that does not.
  stale: Record<string, true>;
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
    stuck: false,
    now: [],
    failure: null,
    heldUp: null,
    asks: [],
    plans: [],
    stored: true,
    steps: recipe.steps,
    lines: recipe.lines,
    cost: 0,
    mark: null,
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
  const [stale, setStale] = useState<Store["stale"]>({});
  const [tab, setTab] = useState<Tab | null>(null);
  const [options, setOptions] = useState<StartOptions | null>(null);
  const [forms, setForms] = useState<Store["forms"]>({});
  const unstored = useRef(new Set<string>());
  // Which state of the list this is, and whether a newer one is on its way.
  const listed = useRef<string | null>(null);
  const listing = useRef(false);
  // Answers can arrive in another order than they were asked for. One counts unless a newer one came before it, so that
  // a slow answer still shows while the page has already asked again. A failure is no answer, and never holds one back.
  const asked = useRef(0);
  const came = useRef(new Map<string, number>());
  const newer = useCallback((what: string) => {
    const mine = (asked.current += 1);
    return (answered: boolean) => {
      if (mine < (came.current.get(what) ?? 0)) return false;
      if (answered) came.current.set(what, mine);
      setStale((current) => (answered === !current[what] ? current : answered ? without(current, what) : { ...current, [what]: true }));
      return answered;
    };
  }, []);

  const refresh = useCallback(async () => {
    const counts = newer("list");
    listing.current = true;
    const answer = await read<RunSummary[]>("/api/recipes");
    listing.current = false;
    if (!counts(Boolean(answer?.data))) return;
    listed.current = answer!.mark ?? null;
    setKnown(answer!.data);
  }, [newer]);

  const load = useCallback(
    async (id: string) => {
      if (unstored.current.has(id)) return;
      const counts = newer(id);
      const answer = await read<RunView>(`/api/recipes/${encodeURIComponent(id)}`);
      if (counts(Boolean(answer))) setLoaded((current) => ({ ...current, [id]: answer!.data }));
    },
    [newer],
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
      const { recipe, projectId, inputs, claudeAccountId, agent, agent_model, choice } = what;
      unstored.current.add(id);
      setStarting((current) => ({ ...current, [id]: viewOf(id, what) }));
      // A recipe that was turned on a moment ago has to be on before it can start.
      void turning.current.then(async () => {
        const { error } = errorOf(await post("/api/recipes", { action: "start", id, projectId, recipe: recipe.name, inputs, claudeAccountId, agent, agent_model, ...choice }));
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
    const counts = newer("options");
    const found = await readSurely<StartOptions>("/api/recipes/start", LOST_READ_MS);
    if (counts(Boolean(found?.data))) setOptions(found!.data);
  }, [newer]);

  const turn = useCallback<Store["turn"]>(
    async (projectId, recipe, on) => {
      // Seen at once. What was asked for before this is older than it, and what anvil says next is final.
      newer("options")(true);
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
    [loadOptions, newer],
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
  const owed = useMemo(() => (runs ?? []).reduce((total, { asks, plans }) => total + asks.filter(forYou).length + plans.length, 0), [runs]);

  useEffect(() => void Promise.resolve().then(refresh), [refresh]);
  useLook({
    ask: () => ({}),
    hear: (look, { marks }) => {
      // Who looks at the flows is told when anvil does not answer.
      if (look ? marks && !listing.current && (look.runs !== listed.current || stale.list) : path.startsWith("/flows")) void refresh();
    },
  });

  const store = useMemo(
    () => ({ runs, stale, views, owed, tab, setTab, refresh, load, answer, cancel, start, refused, options, loadOptions, turn, forms, write }),
    [runs, stale, views, owed, tab, refresh, load, answer, cancel, start, refused, options, loadOptions, turn, forms, write],
  );
  return <Context value={store}>{children}</Context>;
}
