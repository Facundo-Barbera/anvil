import { Button } from "@anvil/ui/button";
import { DataTable } from "@anvil/ui/data-table";
import { StatusBadge } from "@anvil/ui/status-badge";
import { Activity, Ban, Clock, Monitor, MonitorOff, Pause, Play, Trash2 } from "lucide-react";
import Link from "next/link";
import { ActionDialog, type ActionResult } from "../action-dialog";
import { When } from "../threads/when";
import { isOn, usd, type Machine, type MachineAction } from "./types";

const SILENT_MS = 2 * 60_000;

type Handlers = {
  onAction: (action: MachineAction) => Promise<ActionResult>;
  onRun: (action: MachineAction) => void;
};
type Props = Handlers & { label: string; machines: Machine[]; now: number };

const isSilent = (machine: Machine, now: number) =>
  machine.state === "running" && now - Date.parse(machine.last_answer_at ?? machine.started_at) > SILENT_MS;

function span(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function MachineBadge({ machine, now }: { machine: Machine; now: number }) {
  if (machine.can_delete) return <StatusBadge icon={Ban} tone="problem">Stopped, not saved</StatusBadge>;
  if (machine.state === "starting") return <StatusBadge icon={Clock} tone="pending">Starting</StatusBadge>;
  if (machine.state === "stopping") return <StatusBadge icon={Clock} tone="pending">Stopping</StatusBadge>;
  if (machine.state === "stopped") return <StatusBadge icon={Ban} tone="closed">Stopped</StatusBadge>;
  if (isSilent(machine, now)) return <StatusBadge icon={Activity} tone="problem">No answer</StatusBadge>;
  if (machine.thread_state === "running") return <StatusBadge icon={Play}>Running</StatusBadge>;
  return <StatusBadge icon={Pause}>Idle</StatusBadge>;
}

function Status({ machine, now }: { machine: Machine; now: number }) {
  return (
    <div className="grid justify-items-start gap-1">
      <MachineBadge machine={machine} now={now} />
      {isSilent(machine, now) && (
        <p className="text-sm text-muted-foreground">
          {machine.last_answer_at ? (
            <>
              Last answer <When at={machine.last_answer_at} />
            </>
          ) : (
            "It has not answered yet"
          )}
          . Cleaned up after 10 min
        </p>
      )}
    </div>
  );
}

function RunningActions({ machine, onAction, onRun }: Handlers & { machine: Machine }) {
  const { id, thread_id, title, desktop } = machine;
  return (
    <div className="flex flex-wrap gap-2 whitespace-nowrap">
      <ActionDialog
        trigger="Stop"
        about={title}
        icon={<Ban aria-hidden />}
        title="Stop this machine?"
        description={`The machine of “${title}” stops now. Work since the last save may be lost. The thread is kept, and you can continue it later.`}
        confirm="Stop machine"
        cancel="Keep it running"
        action={() => onAction({ action: "stop", thread_id })}
      />
      {desktop && (
        <Button asChild>
          <Link href={`/machines/${id}/desktop`} prefetch={false} aria-label={`Open desktop: ${title}`}>
            <Monitor aria-hidden />
            Open desktop
          </Link>
        </Button>
      )}
      {desktop?.open && (
        <Button
          aria-label={`Close desktop: ${title}`}
          onClick={() => onRun({ action: "desktop", thread_id, open: false })}
        >
          <MonitorOff aria-hidden />
          Close desktop
        </Button>
      )}
    </div>
  );
}

function Delete({ machine, onAction }: Pick<Handlers, "onAction"> & { machine: Machine }) {
  return (
    <ActionDialog
      trigger="Delete"
      about={machine.title}
      icon={<Trash2 aria-hidden />}
      title="Delete this machine and its disk?"
      description={`The work of “${machine.title}” could not be saved after 3 tries, so it exists only on this disk. Deleting destroys the machine and its disk, and that work is lost. You cannot undo this.`}
      confirm="Delete machine and disk"
      cancel="Keep it"
      action={() => onAction({ action: "delete", thread_id: machine.thread_id })}
    />
  );
}

export function MachineTable({ label, machines, now, onAction, onRun }: Props) {
  const on = machines.some(isOn);
  return (
    <DataTable
      label={label}
      stacked
      rows={machines}
      rowKey={({ id }) => id}
      columns={[
        {
          header: "Machine",
          cell: ({ id, thread_id, title, runs_on, asked_by }) => (
            <>
              <Link href={`/threads/${encodeURIComponent(thread_id)}`}>{title}</Link>
              <p className="text-sm text-muted-foreground">
                {runs_on}, {id}, asked by {asked_by}
              </p>
            </>
          ),
        },
        { header: "Status", cell: (machine) => <Status machine={machine} now={now} /> },
        on
          ? {
              header: "Up",
              cell: ({ uptime_seconds, started_at }) => (
                <>
                  <strong>{span(uptime_seconds)}</strong>
                  <p className="text-sm text-muted-foreground">
                    Since <When at={started_at} />
                  </p>
                </>
              ),
            }
          : {
              header: "Stopped",
              cell: ({ stopped_at }) => (stopped_at ? <When at={stopped_at} /> : "Not yet"),
            },
        { header: "Cost so far", numeric: true, cell: (machine) => usd(machine.estimated_cost_usd) },
        ...(on || machines.some(({ can_delete }) => can_delete)
          ? [
              {
                header: "Actions",
                cell: (machine: Machine) =>
                  on ? (
                    <RunningActions machine={machine} onAction={onAction} onRun={onRun} />
                  ) : machine.can_delete ? (
                    <div className="whitespace-nowrap">
                      <Delete machine={machine} onAction={onAction} />
                    </div>
                  ) : (
                    "None needed"
                  ),
              },
            ]
          : []),
      ]}
    />
  );
}
