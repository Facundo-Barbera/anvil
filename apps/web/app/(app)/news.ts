"use client";

import { useEffect, useSyncExternalStore } from "react";
import { shortTitle } from "@anvil/server/threads/title";
import { useGoing } from "./going";
import { LOST_READ_MS, read } from "./ask";

const KEY = "anvil.news";
const PAUSE_MS = 30_000;
// The pauses of a window are not exact, and those of several windows fall between each other.
const EARLY_MS = 5_000;
// What happened while anvil was closed for longer than this is no news: the person who opens it sees the list.
const AWAY_MS = 5 * 60_000;
// A computer that slept for a night has more to tell than anybody reads one by one.
const MOST_AT_ONCE = 5;
const KEPT_KEYS = 200;
const LOOKING = "anvil.looking ";

type News = { key: string; kind: keyof typeof words; thread: string | null; run: string | null; title: string };
// There only while notifications are on. All windows share it, so that each thing is told once.
type Told = { after?: string; asked: number; keys: string[] };

const words = {
  finished: "Finished",
  failed: "Failed",
  plan: "Needs you: its plan waits for your decision",
  question: "Needs you: it asks something",
  silent: "Needs you: its machine does not answer",
};

function told(): Told | null {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null") as Told | null;
  } catch {
    return null;
  }
}

function save(next: Told | null) {
  if (next) localStorage.setItem(KEY, JSON.stringify(next));
  else localStorage.removeItem(KEY);
  // Only other windows hear of it by themselves.
  dispatchEvent(new StorageEvent("storage", { key: KEY }));
}

export const canNotify = () => "Notification" in window && "serviceWorker" in navigator && "locks" in navigator;
const isOn = () => canNotify() && Notification.permission === "granted" && told() !== null;

function watchNews(changed: () => void) {
  addEventListener("storage", changed);
  addEventListener("focus", changed);
  return () => {
    removeEventListener("storage", changed);
    removeEventListener("focus", changed);
  };
}

export const useNewsOn = () => useSyncExternalStore(watchNews, isOn, () => false);

// False when the person or the browser does not allow it.
export async function turnNews(on: boolean) {
  if (on && (await Notification.requestPermission()) !== "granted") return false;
  save(on ? { asked: 0, keys: [] } : null);
  return true;
}

function watchPage(changed: () => void) {
  document.addEventListener("visibilitychange", changed);
  addEventListener("focus", changed);
  addEventListener("blur", changed);
  addEventListener("storage", changed);
  return () => {
    document.removeEventListener("visibilitychange", changed);
    removeEventListener("focus", changed);
    removeEventListener("blur", changed);
    removeEventListener("storage", changed);
  };
}

// Whether somebody looks at this page. A window on another workspace of Hyprland can count as visible, so who wants to be
// told also has to be in the window.
export const useLooking = () => useSyncExternalStore(watchPage, () => !document.hidden && (document.hasFocus() || !isOn()), () => false);

const pathsOf = ({ thread, run }: News) => [...(thread ? [`/threads/${thread}`, `/plans/${thread}`] : []), ...(run ? [`/flows/${run}`] : [])];

function pathOf({ kind, thread, run }: News) {
  if (kind === "plan") return `/plans/${thread}`;
  return run ? `/flows/${run}` : `/threads/${thread}`;
}

async function ask(opened: boolean) {
  const registration = await navigator.serviceWorker.getRegistration();
  const before = told();
  if (!registration?.active || !before || !isOn() || Math.abs(Date.now() - before.asked) < PAUSE_MS - EARLY_MS) return;
  const after = opened && Date.now() - before.asked > AWAY_MS ? undefined : before.after;
  const found = await read<{ at: string; news: News[] }>(`/api/news${after ? `?after=${encodeURIComponent(after)}` : ""}`, AbortSignal.timeout(LOST_READ_MS));
  const answer = found?.data;
  // It can be turned off, or the person can sign out, while this waits.
  if (!answer || !isOn()) return;
  const fresh = answer.news.filter(({ key }) => !before.keys.includes(key));
  save({ after: answer.at, asked: Date.now(), keys: [...before.keys, ...fresh.map(({ key }) => key)].slice(-KEPT_KEYS) });
  if (!after) return;
  const { held = [] } = await navigator.locks.query();
  const looked = new Set(held.map(({ name }) => name));
  const unseen = fresh.filter((news) => !pathsOf(news).some((path) => looked.has(LOOKING + path)));
  const show = (title: string, body: string, path: string, tag: string) =>
    registration.showNotification(title, { body, tag, icon: "/icon-192.png", data: { path } });
  if (unseen.length > MOST_AT_ONCE) return show(`${unseen.length} threads and flows have news`, "Open anvil to see them", "/threads", KEY);
  await Promise.all(unseen.map((news) => show(shortTitle(news.title.replace(/^1\. /, "")), words[news.kind], pathOf(news), news.key)));
}

// One window asks for all of them.
const tell = (opened = false) => navigator.locks.request(KEY, { ifAvailable: true }, async (lock) => lock && ask(opened));

// Tells what happens while nobody looks, and goes where a notification leads. See public/sw.js.
export function useNews() {
  const { path, go } = useGoing();
  const on = useNewsOn();
  const looking = useLooking();

  useEffect(() => {
    // The names of the files only change with their content in a build.
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch((error) => console.warn("Notifications are not available", error));
  }, []);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const opens = ({ data, ports }: MessageEvent) => {
      if (typeof data?.open !== "string") return;
      ports[0]?.postMessage(true);
      go(data.open);
    };
    navigator.serviceWorker.addEventListener("message", opens);
    return () => navigator.serviceWorker.removeEventListener("message", opens);
  }, [go]);

  useEffect(() => {
    if (!on) return;
    void tell(true);
    const timer = setInterval(tell, PAUSE_MS);
    return () => clearInterval(timer);
  }, [on]);

  // Says to the other windows what is looked at here. The browser takes it back when this window closes.
  useEffect(() => {
    if (!on || !looking) return;
    const { promise, resolve } = Promise.withResolvers<void>();
    void navigator.locks.request(LOOKING + path, { mode: "shared" }, () => promise);
    return resolve;
  }, [on, looking, path]);
}
