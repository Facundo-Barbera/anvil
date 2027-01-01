import { agentNames, type Agent } from "@anvil/protocol";
import { Disclosure } from "@anvil/ui/disclosure";
import { Timeline, TimelineItem } from "@anvil/ui/timeline";
import {
  Activity,
  Ban,
  Check,
  Square,
  OctagonX,
  Clock,
  FileCheck,
  Hourglass,
  Pause,
  Pencil,
  Play,
  Plus,
  Send,
  Undo2,
  Upload,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import type { ThreadDetail } from "@/lib/delegation/sources";
import { whereIn, type ShownSetup } from "@/lib/setup";
import { Elapsed } from "../../elapsed";
import { duration } from "../format";
import { until } from "../place";
import { When } from "../when";
import type { ThreadView } from "./load";

type HistoryItem = ThreadDetail["history"][number];

const steps: Record<HistoryItem["action"], [LucideIcon, string]> = {
  create: [Plus, "created the thread"],
  start: [Play, "Work started"],
  propose: [FileCheck, "Plan proposed"],
  request_changes: [Pencil, "asked for changes"],
  approve: [Check, "approved the plan"],
  reply: [Send, "replied"],
  finish: [Check, "Done"],
  fail: [OctagonX, "Failed"],
  withdraw: [Undo2, "removed the message before the agent read it"],
  requeue: [Clock, "The machine stopped, so it starts again"],
  cancel: [Ban, "canceled the thread"],
};

const wasStopped = ({ action, detail }: HistoryItem) =>
  action === "fail" && (detail.failure as { code?: string } | undefined)?.code === "stopped_by_owner";

function noteOf({ action, detail }: HistoryItem, agent: Agent) {
  if (action === "approve") return detail.note;
  if (action === "cancel") return detail.reason;
  if (action === "fail" || action === "requeue") {
    const { message, account, detail: said } = (detail.failure ?? {}) as { message?: string; account?: string; detail?: string };
    return account ? `${agentNames[agent]} account ${account}: ${said}` : message;
  }
  if (action === "request_changes") {
    return ((detail.comments ?? []) as { text: string }[]).map(({ text }) => text).join("\n");
  }
}

function Details({ entry, thread }: { entry: HistoryItem; thread: ThreadDetail }) {
  if (entry.action === "start") {
    const index = thread.turns.findIndex(({ version }) => version === entry.state_version);
    const { ms, startedAt } = thread.turns[index];
    return (
      <p className="text-sm text-muted-foreground">
        Turn {index + 1}. {ms === null ? <><Elapsed from={startedAt} /> so far</> : duration(ms)}
      </p>
    );
  }
  if (entry.action === "propose") {
    const version = Number(entry.detail.plan_version);
    return <Link href={`/plans/${thread.id}?version=${version}`} className="target">Plan version {version}</Link>;
  }
  const note = wasStopped(entry) ? null : noteOf(entry, thread.agent);
  return note ? <p className="whitespace-pre-wrap text-muted-foreground">{String(note)}</p> : null;
}

function Now({ thread: { agent, state, silentMs, noRoom, outOfLimit }, setup }: { thread: ThreadDetail; setup: ShownSetup | null }) {
  const starts = setup?.state === "running" && <TimelineItem time="Now" icon={Clock} title={`Setting up the machine. ${whereIn(setup)}`} />;
  if (state === "running") {
    if (starts && silentMs === null) return starts;
    return silentMs === null ? (
      <TimelineItem time="Now" icon={Play} title="Working" />
    ) : (
      <TimelineItem time="Now" icon={Activity} title={`No answer for ${duration(silentMs)}`} />
    );
  }
  if (state === "waiting") return <TimelineItem time="Now" icon={Pause} title="Waiting for approval" />;
  if (outOfLimit) {
    return (
      <TimelineItem time="Now" icon={Hourglass} title={`Waiting, the ${agentNames[agent]} account ${outOfLimit.name} is out of limit`}>
        <p className="text-sm text-muted-foreground">Until {until(outOfLimit.until)}</p>
      </TimelineItem>
    );
  }
  if (noRoom) {
    return (
      <TimelineItem time="Now" icon={Hourglass} title="Waiting for room in AWS">
        <p className="text-sm text-muted-foreground">{noRoom.reason}</p>
      </TimelineItem>
    );
  }
  return starts || null;
}

type Row = { key: string; at: string; icon: LucideIcon; title: string; children?: ReactNode };

export function History({ thread, setup, pushes, open }: { thread: ThreadDetail; setup: ShownSetup | null; pushes: ThreadView["pushes"]; open?: boolean }) {
  // A turn that ends with a plan, or still owes one, only planned.
  const planned = new Set(
    thread.history.flatMap(({ action, state_version }, index) =>
      action === "start" && ((thread.history[index + 1]?.action === "propose" && thread.history[index + 1].actor_kind === "system") || (index === thread.history.length - 1 && thread.latestPlan !== null && !thread.planApproved)) ? [state_version] : [],
    ),
  );
  const ran = new Set(thread.turns.map(({ version }) => version));
  const rows: Row[] = [
    ...thread.history
      .filter(({ action, state_version }) => action !== "start" || ran.has(state_version))
      .map((entry) => {
        const [icon, words]: [LucideIcon, string] = wasStopped(entry) ? [Square, "Stopped"] : planned.has(entry.state_version) ? [Play, "Planning started"] : steps[entry.action];
        return {
          key: `step-${entry.state_version}`,
          at: entry.created_at,
          icon,
          title: entry.by ? `${entry.by} ${entry.action === "propose" ? "wrote the plan" : words}` : words,
          children: <Details entry={entry} thread={thread} />,
        };
      }),
    ...pushes.map(({ id, at, title }) => ({ key: `push-${id}`, at, icon: Upload, title })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  return (
    <Disclosure title="Timeline" defaultOpen={open}>
      <Timeline>
        {rows.map(({ key, at, icon, title, children }) => (
          <TimelineItem key={key} time={<When at={at} show="clock" />} icon={icon} title={title}>
            {children}
          </TimelineItem>
        ))}
        <Now thread={thread} setup={setup} />
      </Timeline>
    </Disclosure>
  );
}
