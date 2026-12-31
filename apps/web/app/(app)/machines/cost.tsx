import type { BillLine } from "@anvil/protocol";
import { addressHourlyUsd, computeTypes, diskGiBMonthUsd, fileGiBMonthUsd } from "@anvil/protocol";
import { Button } from "@anvil/ui/button";
import { DataTable } from "@anvil/ui/data-table";
import { Disclosure } from "@anvil/ui/disclosure";
import { Notice } from "@anvil/ui/notice";
import { StatusBadge } from "@anvil/ui/status-badge";
import { Calculator, ReceiptText } from "lucide-react";
import type { ReactNode } from "react";
import { fileSize, usd } from "../threads/format";
import { When } from "../threads/when";
import { cents, splitCents } from "./cents";
import type { Filter, Snapshot, Use } from "./types";

const sum = <Item,>(items: Item[], of: (item: Item) => number) => items.reduce((total, item) => total + of(item), 0);
const costOf = ({ time_usd, address_usd, disk_usd }: Pick<Use, "time_usd" | "address_usd" | "disk_usd">) => time_usd + address_usd + disk_usd;
const hours = (count: number) => `${count.toLocaleString("en-GB", { maximumFractionDigits: 1 })} h`;
const machinesOf = (count: number) => `${count} ${count === 1 ? "machine" : "machines"}`;
const money = (amount: number) => `${amount < 0 ? "-" : ""}$${Math.abs(amount).toFixed(2)}`;

type Line = { key: string; what: string; note: ReactNode; amount: number; exact?: number; show?: Filter; strong?: boolean };

// Every line that is not strong is added once, in cents, so the lines add up to the total that is shown.
function linesOf({ uses, files }: Snapshot) {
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

  const mineUsd = sum(own, ({ amount }) => amount);
  const testsUsd = sum(tests, ({ amount }) => amount);
  return {
    lines: [
      ...own,
      { key: "mine", what: tests.length ? "Your use, without tests" : "All machines", note: null, amount: mineUsd, strong: true },
      ...tests,
      shared,
    ],
    mineUsd,
    testsUsd,
    total: mineUsd + testsUsd + shared.amount,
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

// How AWS names what the estimate has, and what it does not have.
const kinds: [RegExp, string, ((use: Use) => number)?][] = [
  [/BoxUsage/, "Machines, time on", ({ time_usd }) => time_usd],
  [/PublicIPv4/, "Public addresses", ({ address_usd }) => address_usd],
  [/VolumeUsage/, "Disks", ({ disk_usd }) => disk_usd],
  [/CPUCredits/, "CPU above the baseline"],
  [/Snapshot/, "Snapshots of machine images"],
  [/DataTransfer|-Bytes/, "Data transfer"],
];

function against(billed: BillLine[], uses: Use[]) {
  const found = new Map(kinds.flatMap(([, what, of]) => (of ? [[what, { what, estimated: sum(uses, of) as number | null, billed: 0 }]] : [])));
  for (const { service, usage_type, usd: amount } of billed) {
    const what = kinds.find(([pattern]) => pattern.test(usage_type))?.[1] ?? service;
    const row = found.get(what) ?? { what, estimated: null, billed: 0 };
    found.set(what, { ...row, billed: row.billed + amount });
  }
  return [...found.values()].toSorted((a, b) => b.billed - a.billed);
}

function Bill({ bill, uses }: Pick<Snapshot, "bill" | "uses">) {
  if (!bill?.read_at) {
    return (
      <Notice kind="info" title={bill?.error ? "AWS did not give the bill" : "AWS was not asked for the bill of this month yet"}>
        <p>
          {bill?.error ? `Cost Explorer answered ${bill.error}. ` : ""}anvil asks once a day, at 09:00 UTC. Until then these are only
          estimates.
        </p>
      </Notice>
    );
  }
  const tagged = bill.anvil.length > 0;
  const rows = against(tagged ? bill.anvil : bill.account, uses);
  const [billed, estimated] = [sum(rows, (row) => row.billed), sum(rows, (row) => row.estimated ?? 0)];
  const whole = sum(bill.account, (line) => line.usd);
  return (
    <>
      <p className="text-sm text-muted-foreground">
        {tagged ? `What has the tag of anvil. The whole AWS account: ${money(whole)}.` : "The whole AWS account, also what is not of anvil."} Before
        credits, read <When at={bill.read_at} />. AWS adds the last day later.
        {bill.error && ` The last read failed: ${bill.error}.`}
      </p>
      {!tagged && (
        <Notice kind="info" title="AWS does not tell yet which part is anvil">
          <p>
            In the AWS console, Billing and Cost Management, Cost allocation tags: activate <code>anvil:managed</code>, and then choose
            Backfill tags from this month.
          </p>
        </Notice>
      )}
      <DataTable
        label="The bill of AWS against the estimate"
        stacked
        rows={rows}
        rowKey={({ what }) => what}
        columns={[
          { header: "What", onSmall: "title", cell: ({ what }) => what, total: "Total" },
          { header: "Billed", numeric: true, cell: (row) => money(row.billed), total: money(billed) },
          { header: "Estimated", numeric: true, cell: (row) => (row.estimated === null ? "Not counted" : money(row.estimated)), total: money(estimated) },
          { header: "Difference", numeric: true, cell: (row) => money(row.billed - (row.estimated ?? 0)), total: money(billed - estimated) },
        ]}
      />
    </>
  );
}

export function Cost({ snapshot, tests, onShow }: { snapshot: Snapshot; tests: boolean; onShow: (filter: Filter) => void }) {
  const { lines, total } = linesOf(snapshot);
  const perHour = Object.entries(computeTypes).map(([name, { hourlyUsd }]) => `$${hourlyUsd} for ${name}`).join(" and ");
  return (
    <section className="grid gap-3">
      <h2>What it cost</h2>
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
      {tests && (
        <>
          <h3 className="flex flex-wrap items-center gap-x-3 pt-2 text-sm">
            Against the bill <StatusBadge icon={ReceiptText} tone="closed">Billed</StatusBadge>
          </h3>
          <Bill bill={snapshot.bill} uses={snapshot.uses} />
        </>
      )}
      <Disclosure title="How it is estimated, and what is missing">
        <p className="text-sm">
          List prices of us-east-1: {perHour} per hour on, ${addressHourlyUsd} per hour for the public address, ${diskGiBMonthUsd} per GB of
          disk and month, and ${fileGiBMonthUsd} per GB of files and month. A part of a month costs that part of its hours.
        </p>
        <p className="text-sm">
          Not estimated, because anvil does not measure it: CPU above the baseline of ec2-small ($0.04 per vCPU and hour), Lambda, logs,
          secrets, the saved work of threads, machine images and the machines that build them, and data transfer. The bill has them.
        </p>
      </Disclosure>
    </section>
  );
}
