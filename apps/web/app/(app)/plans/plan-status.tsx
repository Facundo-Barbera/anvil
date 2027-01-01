import { StatusBadge } from "@anvil/ui/status-badge";
import { Check, CircleStop, Clock, Pencil } from "lucide-react";
import type { PlannedThread } from "@anvil/server/plans/threads";

type Props = { thread: PlannedThread; version?: number };

export function PlanStatus({ thread, version = thread.latest_plan_version }: Props) {
  if (version === thread.approved_plan_version) return <StatusBadge icon={Check}>Version {version} approved</StatusBadge>;
  if (version !== thread.latest_plan_version)
    return (
      <StatusBadge icon={CircleStop} tone="closed">
        Older version
      </StatusBadge>
    );
  if (thread.waiting_for === "approval")
    return (
      <StatusBadge icon={Clock} tone="attention">
        Version {version} waits for approval
      </StatusBadge>
    );
  if (thread.state === "queued" || thread.state === "running")
    return <StatusBadge icon={Pencil}>Version {version + 1} being written</StatusBadge>;
  return (
    <StatusBadge icon={CircleStop} tone="closed">
      Version {version} not approved
    </StatusBadge>
  );
}
