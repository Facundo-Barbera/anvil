import type { ThreadSummary } from "@/lib/delegation/sources";
import type { Placing } from "@anvil/server/threads/types";

const HOUR = 60 * 60_000;

export const canSettle = ({ state, settledAt }: ThreadSummary) => !settledAt && ["done", "failed", "canceled"].includes(state);

// What a thread looks like once anvil did what was asked. The function place_thread of the database does the same.
export function changeOf(thread: ThreadSummary, { settled, pinned, snoozed_until: until }: Placing) {
  const now = new Date().toISOString();
  const next = { pinned: thread.pinned, snoozedUntil: thread.snoozedUntil, settledAt: thread.settledAt, settledBecause: thread.settledBecause, lastAt: thread.lastAt };
  if (settled && !thread.settledAt) Object.assign(next, { pinned: false, snoozedUntil: null, settledAt: now, settledBecause: "owner" });
  else if (thread.settledAt && (settled === false || pinned || until)) Object.assign(next, { settledAt: null, settledBecause: null, lastAt: now });
  if (pinned !== undefined) {
    if (!pinned && thread.pinned) next.lastAt = now;
    next.pinned = pinned;
  }
  if (until !== undefined) {
    if (!until && thread.snoozedUntil) next.lastAt = now;
    next.snoozedUntil = until;
  }
  const own = thread.place === "run" || thread.place === "plan" || thread.place === "rehearsal";
  const place = own ? thread.place : next.settledAt ? "settled" : next.snoozedUntil ? "snoozed" : "current";
  return { ...next, place } as const;
}

export const whereItWas = ({ settledAt, pinned, snoozedUntil }: ThreadSummary): Placing =>
  settledAt ? { settled: true } : { settled: false, pinned, snoozed_until: snoozedUntil };

export function wordsOf({ settled, pinned, snoozed_until }: Placing) {
  if (settled !== undefined) return settled ? "Settled" : "Brought back";
  if (pinned !== undefined) return pinned ? "Pinned" : "Unpinned";
  return snoozed_until ? `Snoozed until ${until(snoozed_until)}` : "Awake again";
}

export const settledBecause: Record<NonNullable<ThreadSummary["settledBecause"]>, string> = {
  owner: "by you",
  bot: "by a bot",
  landed: "because its change was merged or closed",
  inactive: "after days without activity",
  cleanup: "when anvil began to settle threads",
};

export function until(at: string) {
  const [date, now] = [new Date(at), new Date()];
  const time = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === now.toDateString()) return time;
  const near = date.getTime() - now.getTime() < 6 * 24 * HOUR;
  return `${date.toLocaleDateString("en-GB", near ? { weekday: "short" } : { day: "numeric", month: "short" })} ${time}`;
}

// The times that a thread can be put off to with one click.
export function laterTimes() {
  const now = new Date();
  const morning = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 9).toISOString();
  const monday = (8 - now.getDay()) % 7 || 7;
  return [
    { label: "Snooze for 3 hours", at: new Date(now.getTime() + 3 * HOUR).toISOString() },
    { label: "Snooze until tomorrow", at: morning(1) },
    ...(monday > 1 ? [{ label: "Snooze until Monday", at: morning(monday) }] : []),
  ];
}
