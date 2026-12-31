import { Button } from "@anvil/ui/button";
import { Choice, type Option } from "@anvil/ui/choice";
import { DataTable } from "@anvil/ui/data-table";
import { Facts } from "@anvil/ui/facts";
import { Input } from "@anvil/ui/field";
import { StatusBadge } from "@anvil/ui/status-badge";
import { Activity, ArrowDown, ArrowUp, Ban, ChevronLeft, ChevronRight, CircleOff, Clock, MessageSquare, Monitor, MonitorOff, Pause, Play, Trash2, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useState, type ComponentProps } from "react";
import { ActionDialog, type ActionResult } from "../action-dialog";
import { shortTitle } from "@/lib/threads/title";
import { duration, usd } from "../threads/format";
import { Figures, gb, LossCard } from "../threads/losses";
import { When } from "../threads/when";
import { splitCents } from "./cents";
import { isOn, type Machine, type MachineAction, type MachineView, type Snapshot } from "./types";

const SILENT_MS = 2 * 60_000;
const HOUR = 3_600_000;

type Handlers = {
  onAction: (action: MachineAction) => Promise<ActionResult>;
  onRun: (action: MachineAction) => void;
};

const isSilent = (machine: Machine, now: number) =>
  machine.state === "running" && now - Date.parse(machine.last_answer_at ?? machine.started_at) > SILENT_MS;

function MachineBadge({ machine, now }: { machine: Machine; now: number }) {
  if (machine.can_delete) return <StatusBadge icon={Ban} tone="problem">Not saved</StatusBadge>;
  if (machine.state === "destroyed") return <StatusBadge icon={CircleOff} tone="closed">Removed</StatusBadge>;
  if (machine.state === "starting") return <StatusBadge icon={Clock} tone="closed">Starting</StatusBadge>;
  if (machine.state === "stopping") return <StatusBadge icon={Clock} tone="closed">Stopping</StatusBadge>;
  if (machine.state === "stopped") return <StatusBadge icon={Ban} tone="closed">Stopped</StatusBadge>;
  if (isSilent(machine, now)) return <StatusBadge icon={Activity} tone="problem">No answer</StatusBadge>;
  if (machine.thread_state === "running") return <StatusBadge icon={Play}>Running</StatusBadge>;
  return <StatusBadge icon={Pause}>Idle</StatusBadge>;
}

const threadOf = ({ thread_id }: Machine) => `/threads/${encodeURIComponent(thread_id)}`;

function Actions({ machine, onAction, onRun }: Handlers & { machine: Machine }) {
  const { id, thread_id, title, desktop } = machine;
  if (!machine.own || (!isOn(machine) && !machine.can_delete)) return null;
  return (
    <div className="flex flex-wrap gap-2 *:whitespace-nowrap">
      {machine.can_delete && (
        <ActionDialog
          trigger="Delete"
          about={title}
          icon={<Trash2 aria-hidden />}
          title="Delete this machine and its disk?"
          description={`The work of “${title}” could not be saved after 3 tries, so it exists only on this disk. Deleting destroys the machine and its disk, and that work is lost. You cannot undo this.`}
          confirm="Delete machine and disk"
          cancel="Keep it"
          action={() => onAction({ action: "delete", thread_id })}
        />
      )}
      {isOn(machine) && (
        <Button aria-label={`Stop: ${title}`} onClick={() => onRun({ action: "stop", thread_id })}>
          <Ban aria-hidden />
          Stop
        </Button>
      )}
      {isOn(machine) && desktop && (
        <Button asChild>
          <Link href={`/machines/${id}/desktop`} prefetch={false} aria-label={`Open desktop: ${title}`}>
            <Monitor aria-hidden />
            Open desktop
          </Link>
        </Button>
      )}
      {isOn(machine) && desktop?.open && (
        <Button aria-label={`Close desktop: ${title}`} onClick={() => onRun({ action: "desktop", thread_id, open: false })}>
          <MonitorOff aria-hidden />
          Close desktop
        </Button>
      )}
    </div>
  );
}

function Details({ machine, now, ...handlers }: Handlers & { machine: Machine; now: number }) {
  const [time, address, disk] = splitCents([machine.time_usd, machine.address_usd, machine.disk_usd]);
  const facts = [
    { label: "Claude account", value: machine.claude_account },
    { label: "Machine", value: `${machine.id}, ${machine.runs_on}` },
    {
      label: "Last answer",
      value: machine.last_answer_at ? <When at={machine.last_answer_at} /> : "It has not answered yet",
    },
    {
      label: "Figures",
      value: machine.vitals && machine.vitals_at && (
        <>
          <Figures vitals={machine.vitals} />, <When at={machine.vitals_at} />
        </>
      ),
    },
    { label: "This month", value: `${duration(machine.on_hours * HOUR)} on, and its disk for ${duration(machine.disk_hours * HOUR)}` },
    { label: "Cost", value: `$${time!.toFixed(2)} on, $${address!.toFixed(2)} public address, $${disk!.toFixed(2)} disk` },
  ];
  return (
    <div className="grid gap-3 pl-8.5 text-sm phone:pl-0 *:min-w-0">
      {isSilent(machine, now) && <p>It does not answer. It is cleaned up after 10 minutes without an answer.</p>}
      <Actions machine={machine} {...handlers} />
      {/* On a phone the whole card opens these details, so the name is not the link there. */}
      {machine.own && (
        <Button asChild className="justify-self-start desk:hidden">
          <Link href={threadOf(machine)}>
            <MessageSquare aria-hidden />
            Open thread
          </Link>
        </Button>
      )}
      {machine.last_loss && <LossCard loss={machine.last_loss} open />}
      <Facts items={facts.filter(({ value }) => value)} />
    </div>
  );
}

const stateOptions: { value: MachineView["state"]; label: string }[] = [
  { value: "all", label: "All" },
  { value: "listed", label: "Not removed" },
  { value: "on", label: "On" },
  { value: "starting", label: "Starting" },
  { value: "running", label: "Running" },
  { value: "stopping", label: "Stopping" },
  { value: "stopped", label: "Stopped" },
  { value: "removed", label: "Removed" },
];

function askerOptions({ askers, uses }: Snapshot): Option[] {
  const has = (grp: string) => uses.some((use) => use.grp === grp);
  return [
    { value: "mine", label: has("checks") || has("e2e") ? "You and your bots" : "Everyone" },
    ...askers.map(({ value, name }) => ({ value, label: name === "you" ? "Only you" : name })),
    ...(has("checks") ? [{ value: "checks", label: "Checks of anvil" }] : []),
    ...(has("e2e") ? [{ value: "e2e", label: "Test account" }] : []),
    ...(has("checks") || has("e2e") ? [{ value: "all", label: "Everyone, with tests" }] : []),
  ];
}

// The months since the first machine, the newest first.
function monthOptions({ since, at }: Snapshot): Option[] {
  const [first, last] = [new Date(since ?? at), new Date(at)];
  const count = (last.getUTCFullYear() - first.getUTCFullYear()) * 12 + last.getUTCMonth() - first.getUTCMonth() + 1;
  return Array.from({ length: count }, (_, back) => {
    const month = new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth() - back, 1));
    return { value: month.toISOString().slice(0, 7), label: month.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }) };
  });
}

function Pick({ label, options, value, onChange }: { label: string; options: Option[]; value: string; onChange: (value: string) => void }) {
  const chosen = options.find((option) => option.value === value)?.label ?? "None";
  return (
    <Choice
      label={label}
      options={options}
      value={value}
      onChange={onChange}
      className="bg-tint text-foreground"
      trigger={
        <span className="truncate">
          {label}: {chosen}
        </span>
      }
    />
  );
}

type Props = Handlers & { snapshot: Snapshot; view: MachineView; onView: (change: Partial<MachineView>) => void };

const free = (mb: number | undefined) => (mb === undefined ? "None" : `${gb(mb)} GB free`);

export function MachineTable({ snapshot, view, onView, onAction, onRun }: Props) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const { machines, total, page, at } = snapshot;
  const parts = splitCents([total.time_usd, total.address_usd, total.disk_usd]);
  const [time, address, disk] = parts.map((part) => `$${part.toFixed(2)}`);
  const from = page * view.size;
  const months = monthOptions(snapshot);

  const toggle = (id: string) =>
    setOpen((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  // Words start at A, and figures at the highest.
  const sortBy = (sort: MachineView["sort"]) =>
    onView({
      sort,
      page: 0,
      order: sort === view.sort ? (view.order === "down" ? "up" : "down") : ["name", "by", "type", "state"].includes(sort) ? "up" : "down",
    });

  // A card of a phone has the name, the state, the hours and the cost. The rest is in its details or only on a wider screen.
  const columns: ComponentProps<typeof DataTable<Machine, MachineView["sort"]>>["columns"] = [
    {
      header: "Name",
      sort: "name",
      onSmall: "title",
      cell: (machine) => {
        const name = shortTitle(machine.title);
        const text = (className: string) => (
          <span title={machine.title} className={`line-clamp-2 font-medium ${className}`}>
            {name}
          </span>
        );
        const account = machine.claude_account && <span className="block text-muted-foreground">Claude: {machine.claude_account}</span>;
        if (!machine.own) return <>{text("")}{account}</>;
        return (
          <>
            <Link href={threadOf(machine)} title={machine.title} className="line-clamp-2 font-medium phone:hidden">
              {name}
            </Link>
            {text("desk:hidden")}
            {account}
          </>
        );
      },
      total: `${total.machines} ${total.machines === 1 ? "machine" : "machines"}`,
    },
    { header: "Asked by", onSmall: "hidden", sort: "by", cell: ({ asked_by }) => asked_by },
    { header: "Type", onSmall: "hidden", sort: "type", cell: ({ runs_on }) => <span className="whitespace-nowrap">{runs_on}</span> },
    {
      header: "State",
      sort: "state",
      onSmall: "plain",
      cell: (machine) => (
        <div className="grid justify-items-start gap-1">
          <MachineBadge machine={machine} now={at} />
          {machine.last_loss && <StatusBadge icon={TriangleAlert} tone="problem">Was lost</StatusBadge>}
        </div>
      ),
    },
    { header: "Memory", onSmall: "hidden", sort: "memory", numeric: true, cell: ({ vitals }) => free(vitals?.memory?.freeMb) },
    { header: "Disk", onSmall: "hidden", sort: "disk", numeric: true, cell: ({ vitals }) => free(vitals?.disk?.freeMb) },
    { header: "Load", onSmall: "hidden", sort: "load", numeric: true, cell: ({ vitals }) => vitals?.load ?? "None" },
    { header: "Started", onSmall: "hidden", sort: "started", cell: ({ started_at }) => <When at={started_at} /> },
    {
      header: "Stopped",
      onSmall: "hidden",
      sort: "stopped",
      cell: (machine) => (machine.stopped_at && !isOn(machine) ? <When at={machine.stopped_at} /> : "Not yet"),
    },
    { header: "Hours", sort: "hours", numeric: true, cell: ({ on_hours }) => on_hours.toFixed(2), total: total.on_hours.toFixed(2) },
    {
      header: "Cost",
      sort: "cost",
      numeric: true,
      cell: ({ time_usd, address_usd, disk_usd }) => usd(time_usd + address_usd + disk_usd).replace("less than ", "<"),
      total: `$${parts.reduce((sum, part) => sum + part, 0).toFixed(2)}`,
    },
  ];
  const Order = view.order === "down" ? ArrowDown : ArrowUp;

  return (
    <div className="grid gap-3 *:min-w-0">
      <div role="search" aria-label="Machines" className="flex flex-wrap items-center gap-2">
        <Input
          type="search"
          aria-label="Search the machines"
          placeholder="Search"
          maxLength={100}
          value={view.search}
          onChange={({ target }) => onView({ search: target.value, page: 0 })}
          className="desk:w-56"
        />
        <Pick
          label="State"
          options={stateOptions}
          value={view.state}
          onChange={(state) => onView({ state: state as MachineView["state"], page: 0 })}
        />
        <Pick label="Asked by" options={askerOptions(snapshot)} value={view.by} onChange={(by) => onView({ by, page: 0 })} />
        {snapshot.claude.length > 1 && (
          <Pick
            label="Claude account"
            options={[{ value: "all", label: "All" }, ...snapshot.claude.map(({ id, name }) => ({ value: id, label: name }))]}
            value={view.account}
            onChange={(account) => onView({ account, page: 0 })}
          />
        )}
        {months.length > 1 && <Pick label="Month" options={months} value={view.month} onChange={(month) => onView({ month, page: 0 })} />}
        {/* Cards have no headers to press. */}
        <div className="flex flex-wrap gap-2 desk:hidden">
          <Pick
            label="Sort"
            options={columns.flatMap(({ header, sort }) => (sort ? [{ value: sort, label: header }] : []))}
            value={view.sort}
            onChange={(sort) => sort !== view.sort && sortBy(sort as MachineView["sort"])}
          />
          <Button onClick={() => sortBy(view.sort)}>
            <Order aria-hidden />
            {view.order === "down" ? "Descending" : "Ascending"}
          </Button>
        </div>
      </div>
      <DataTable
        label="Machines"
        fixed
        rows={machines}
        rowKey={({ id }) => id}
        sort={{ by: view.sort, down: view.order === "down", onSort: sortBy }}
        details={{
          open,
          onToggle: toggle,
          name: ({ title }) => shortTitle(title),
          of: (machine) => <Details machine={machine} now={at} onAction={onAction} onRun={onRun} />,
        }}
        stacked
        columns={columns}
      />
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm">
        <p role="status" className="text-muted-foreground">
          {total.machines === 0
            ? "No machine matches."
            : `${from + 1} to ${from + machines.length} of ${total.machines}. The total of all of them: ${time} on, ${address} public addresses, ${disk} disks.`}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Pick
            label="Rows"
            options={["25", "50", "100"].map((value) => ({ value, label: value }))}
            value={String(view.size)}
            onChange={(size) => onView({ size: Number(size) as MachineView["size"], page: 0 })}
          />
          <Button disabled={page === 0} onClick={() => onView({ page: page - 1 })}>
            <ChevronLeft aria-hidden />
            Previous
          </Button>
          <Button disabled={from + machines.length >= total.machines} onClick={() => onView({ page: page + 1 })}>
            Next
            <ChevronRight aria-hidden />
          </Button>
        </div>
      </div>
    </div>
  );
}
