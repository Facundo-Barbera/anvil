import { addressHourlyUsd, computeTypes, diskGiBMonthUsd, fargateHourlyUsd, fileGiBMonthUsd } from "@anvil/protocol";
import { Button } from "@anvil/ui/button";
import { DataTable } from "@anvil/ui/data-table";
import { Disclosure } from "@anvil/ui/disclosure";
import { StatusBadge } from "@anvil/ui/status-badge";
import { Calculator } from "lucide-react";
import type { ReactNode } from "react";
import { fileSize, usd } from "../threads/format";
import { cents, splitCents } from "./cents";
import type { Filter, Snapshot, Use } from "./types";

const sum = <Item,>(items: Item[], of: (item: Item) => number) => items.reduce((total, item) => total + of(item), 0);
const costOf = ({ time_usd, address_usd, disk_usd }: Pick<Use, "time_usd" | "address_usd" | "disk_usd">) => time_usd + address_usd + disk_usd;
const hours = (count: number) => `${count.toLocaleString("en-GB", { maximumFractionDigits: 1 })} h`;
const machinesOf = (count: number) => `${count} ${count === 1 ? "machine" : "machines"}`;
const money = (amount: number) => `$${amount.toFixed(2)}`;

type Line = { key: string; what: string; note: ReactNode; amount: number; exact?: number; show?: Filter; strong?: boolean };

// Every line that is not strong is added once, in cents, so the lines add up to the total that is shown.
function linesOf({ uses, files, environments, servers }: Snapshot) {
  const mine = uses.filter(({ grp }) => grp === "mine");
  const [here, gone] = [mine.filter(({ removed }) => !removed), mine.filter(({ removed }) => removed)];
  const [timeHere, timeGone, address, disk] = splitCents([
    sum(here, ({ time_usd }) => time_usd),
    sum(gone, ({ time_usd }) => time_usd),
    sum(mine, ({ address_usd }) => address_usd),
    sum(mine, ({ disk_usd }) => disk_usd),
  ]) as [number, number, number, number];
  const machines = (list: Use[]) =>
    `${machinesOf(sum(list, (use) => use.machines))}, ${hours(sum(list, ({ on_hours }) => on_hours))} on. With address and disk, ${usd(sum(list, costOf))}.`;

  const own: Line[] = [
    { key: "here", what: "Machines listed now", note: machines(here), amount: timeHere, show: { by: "mine", state: "listed" } },
    { key: "gone", what: "Machines already removed", note: machines(gone), amount: timeGone, show: { by: "mine", state: "removed" } },
    {
      key: "address",
      what: "Public addresses",
      note: `Each machine has a public IPv4 address while it is on, which AWS charges apart: $${addressHourlyUsd} per hour.`,
      amount: address,
    },
    {
      key: "disk",
      what: "Disks",
      note: `${hours(sum(mine, ({ disk_hours }) => disk_hours))} of disk. A stopped machine keeps its disk for 4 hours, so that a follow-up goes on fast, and then it is removed. That is why disks last longer than machines run.`,
      amount: disk,
    },
  ];
  const tests = [
    { grp: "checks", what: "Checks of anvil in your account" },
    { grp: "e2e", what: "Test account, e2e@anvil.bixku.dev" },
  ].flatMap(({ grp, what }): Line[] => {
    const list = uses.filter((use) => use.grp === grp);
    if (!list.length) return [];
    const note = `${machinesOf(sum(list, (use) => use.machines))}, ${hours(sum(list, ({ on_hours }) => on_hours))} on. Machines, addresses and disks.`;
    return [{ key: grp, what, note, amount: cents(sum(list, costOf)) / 100, show: { by: grp } }];
  });
  const shared: Line = {
    key: "files",
    what: "Files kept from threads",
    note: `${fileSize(files.bytes)} of artifacts in S3. The saved work of threads and attachments are not in it.`,
    amount: cents(files.usd) / 100,
    exact: files.usd,
  };

  const images: Line[] = environments.builds
    ? [{
        key: "environments",
        what: "Images of environments",
        note: `${machinesOf(environments.builds)}, ${hours(environments.hours)}, that installed what .anvil/environment.yml of a project asks for.`,
        amount: cents(environments.usd) / 100,
        exact: environments.usd,
      }]
    : [];

  const devServers: Line[] = servers.starts + servers.builds
    ? [{
        key: "servers",
        what: "Dev servers on Fargate",
        note: `${hours(servers.hours)} on in ${servers.starts} ${servers.starts === 1 ? "start" : "starts"}, with address and disk, and ${hours(servers.build_hours)} of machines that made their containers.`,
        amount: cents(servers.usd) / 100,
        exact: servers.usd,
      }]
    : [];

  const mineUsd = sum(own, ({ amount }) => amount);
  const testsUsd = sum(tests, ({ amount }) => amount);
  return {
    lines: [
      ...own,
      { key: "mine", what: tests.length ? "Your use, without tests" : "All machines", note: null, amount: mineUsd, strong: true },
      ...tests,
      ...images,
      ...devServers,
      shared,
    ],
    mineUsd,
    testsUsd,
    total: mineUsd + testsUsd + sum([...images, ...devServers], ({ amount }) => amount) + shared.amount,
  };
}

export function monthSoFar(snapshot: Snapshot) {
  const { total, mineUsd, testsUsd } = linesOf(snapshot);
  const { month, elapsed } = snapshot;
  const name = new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", timeZone: "UTC" });
  const parts = testsUsd > 0 ? `, ${usd(mineUsd)} of your use and ${usd(testsUsd)} of tests` : "";
  if (elapsed === 1) return `${name}: ${usd(total)}${parts}.`;
  return `${name} so far: ${usd(total)}${parts}. Expected by month end: ${usd(total / elapsed)}.`;
}

export function Cost({ snapshot, onShow }: { snapshot: Snapshot; onShow: (filter: Filter) => void }) {
  const { lines, total } = linesOf(snapshot);
  const perHour = Object.entries(computeTypes).map(([name, { hourlyUsd }]) => `$${hourlyUsd} for ${name}`).join(" and ");
  return (
    <section className="grid gap-3">
      <h2>What it cost</h2>
      <p className="max-w-[70ch] text-sm text-muted-foreground">
        These costs are estimates: the hours that anvil measured, at the prices that AWS publishes. They are not the bill of AWS.
      </p>
      <DataTable
        label="What this month cost"
        stacked
        rows={lines}
        rowKey={({ key }) => key}
        columns={[
          {
            header: "Where it comes from",
            onSmall: "title",
            cell: ({ what, note, strong }) => (
              <>
                {strong ? <strong>{what}</strong> : <span className="font-medium">{what}</span>}
                {note && <p className="max-w-[70ch] text-sm text-muted-foreground">{note}</p>}
              </>
            ),
            total: "Total",
          },
          { header: "Basis", cell: () => <StatusBadge icon={Calculator} tone="closed">Estimated</StatusBadge>, total: <StatusBadge icon={Calculator} tone="closed">Estimated</StatusBadge> },
          {
            header: "Machines",
            cell: ({ what, show }) =>
              show ? (
                <Button aria-label={`Show in the table: ${what}`} onClick={() => onShow(show)}>
                  Show
                </Button>
              ) : null,
          },
          {
            header: "Cost",
            numeric: true,
            cell: ({ amount, exact, strong }) => {
              const text = exact && amount === 0 ? usd(exact) : money(amount);
              return strong ? <strong>{text}</strong> : text;
            },
            total: money(total),
          },
        ]}
      />
      <Disclosure title="How it is estimated, and what is missing">
        <p className="text-sm">
          List prices of us-east-1: {perHour} per hour on, ${addressHourlyUsd} per hour for the public address, ${diskGiBMonthUsd} per GB of
          disk and month, and ${fileGiBMonthUsd} per GB of files and month. Fargate costs ${fargateHourlyUsd.cpu} per vCPU and
          ${fargateHourlyUsd.memoryGiB} per GB of memory, each hour. A part of a month costs that part of its hours.
        </p>
        <p className="text-sm">
          Not estimated, because anvil does not measure it: CPU above the baseline of ec2-small ($0.04 per vCPU and hour), Lambda, logs,
          secrets, the saved work of threads, the containers and saved disks of dev servers, the storage of machine images, the machines that build those of anvil, and data transfer.
        </p>
      </Disclosure>
    </section>
  );
}
