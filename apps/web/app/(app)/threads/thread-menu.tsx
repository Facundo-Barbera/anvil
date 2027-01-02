"use client";

import { Button } from "@anvil/ui/components/ui/button";
import { Input } from "@anvil/ui/components/ui/input";
import { Field } from "@anvil/ui/field";
import { Menu } from "@anvil/ui/menu";
import { AlarmClock, AlarmClockOff, Archive, ArchiveRestore, CalendarClock, Pin, PinOff } from "lucide-react";
import { useState } from "react";
import type { ThreadSummary } from "@/lib/delegation/sources";
import { ActionDialog } from "../action-dialog";
import { useThreads } from "../thread-store";
import { canSettle, laterTimes, until } from "./place";

type Props = { thread: ThreadSummary; className?: string };

export function SettleButton({ thread, className, words }: Props & { words?: boolean }) {
  const { put } = useThreads();
  if (!thread.settledAt && !canSettle(thread)) return null;
  const [Icon, label] = thread.settledAt ? [ArchiveRestore, "Bring back"] : [Archive, "Settle"];
  return (
    <Button
      variant="ghost"
      aria-label={words ? undefined : `${label}: ${thread.title}`}
      title={words ? undefined : label}
      onClick={() => put(thread, { settled: !thread.settledAt })}
      className={className}
    >
      <Icon aria-hidden />
      {words && label}
    </Button>
  );
}

export function ThreadMenu({ thread, className }: Props) {
  const { put } = useThreads();
  const [picking, setPicking] = useState(false);
  const { settledAt, pinned, snoozedUntil } = thread;
  const snooze = (at: string) => put(thread, { snoozed_until: at });

  const groups = () => [
    [
      ...(settledAt ? [{ label: "Bring back", icon: ArchiveRestore, onSelect: () => put(thread, { settled: false }) }] : []),
      ...(canSettle(thread) ? [{ label: "Settle", icon: Archive, onSelect: () => put(thread, { settled: true }) }] : []),
      pinned
        ? { label: "Unpin", icon: PinOff, onSelect: () => put(thread, { pinned: false }) }
        : { label: "Pin", icon: Pin, onSelect: () => put(thread, { pinned: true }) },
    ],
    [
      ...(snoozedUntil
        ? [{ label: "Wake now", icon: AlarmClockOff, note: until(snoozedUntil), onSelect: () => put(thread, { snoozed_until: null }) }]
        : []),
      ...laterTimes().map(({ label, at }) => ({ label, icon: AlarmClock, note: until(at), onSelect: () => snooze(at) })),
      { label: "Choose a time", icon: CalendarClock, onSelect: () => setPicking(true) },
    ],
  ];

  return (
    <>
      <Menu label={`More for ${thread.title}`} groups={groups} className={className} />
      {picking && (
        <ActionDialog
          open
          onOpenChange={setPicking}
          trigger="Snooze"
          icon={<AlarmClock aria-hidden />}
          title="Snooze until"
          description="It goes on working, and comes back early when it needs you, fails or gets a message."
          action={async (form) => {
            const at = new Date(String(form.get("at")));
            if (!(at.getTime() > Date.now())) return { error: "Choose a time in the future." };
            snooze(at.toISOString());
            return {};
          }}
        >
          <Field label="Day and time">
            <Input type="datetime-local" name="at" required />
          </Field>
        </ActionDialog>
      )}
    </>
  );
}
