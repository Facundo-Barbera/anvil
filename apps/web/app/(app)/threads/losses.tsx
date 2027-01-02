import type { Vitals } from "@anvil/protocol";
import { Disclosure } from "@anvil/ui/disclosure";
import { Facts } from "@anvil/ui/facts";
import type { Loss } from "@/lib/machines/losses";
import { When } from "./when";

export const gb = (mb: number) => (mb / 1024).toFixed(1);

const memoryOf = ({ memory }: Partial<Vitals>) => memory && `${gb(memory.freeMb)} of ${gb(memory.totalMb)} GB free`;
const diskOf = ({ disk }: Partial<Vitals>) => disk && `${gb(disk.freeMb)} of ${gb(disk.totalMb)} GB free`;
const loadOf = ({ load, cpus }: Partial<Vitals>) => load !== undefined && `${load} on ${cpus} CPUs`;

export function Figures({ vitals }: { vitals: Partial<Vitals> }) {
  const figures = [
    ["Memory", memoryOf(vitals)],
    ["disk", diskOf(vitals)],
    ["load", loadOf(vitals)],
  ].filter(([, value]) => value);
  return figures.map((figure) => figure.join(" ")).join(", ");
}

const Lines = ({ text }: { text: string }) => (
  <pre className="max-h-60 overflow-auto rounded-md bg-muted px-3 py-2 text-xs whitespace-pre-wrap wrap-anywhere">{text}</pre>
);

function killedOf({ oomKills, lastOomKill }: Partial<Vitals>) {
  if (oomKills === undefined) return null;
  return oomKills ? `${oomKills}, the last one ${lastOomKill ?? "unknown"}` : "Nothing";
}

// What is known about the end of a machine. It says "Unknown" when that proves no cause.
export function LossCard({ loss, open }: { loss: Loss; open?: boolean }) {
  const vitals = loss.vitals ?? {};
  const facts = [
    { label: "Cause", value: loss.cause },
    { label: "Lost", value: <When at={loss.lost_at} /> },
    { label: "Last step", value: `${loss.step + 1}, ${loss.step_kind}` },
    { label: "Last figures", value: loss.vitals_at ? <When at={loss.vitals_at} /> : "None" },
    { label: "Memory", value: memoryOf(vitals) },
    { label: "Disk", value: diskOf(vitals) },
    { label: "Load", value: loadOf(vitals) },
    { label: "Biggest", value: vitals.processes?.map(({ name, memoryMb }) => `${name} ${memoryMb} MB`).join(", ") },
    { label: "Killed for lack of memory", value: killedOf(vitals) },
    { label: "EC2 state", value: [loss.ec2_state, loss.ec2_reason].filter(Boolean).join(", ") },
    {
      label: "EC2 checks",
      value: loss.host_check && `hardware ${loss.host_check}, system ${loss.system_check ?? "unknown"}`,
    },
    { label: "Log ended", value: loss.journal_ended_at && <When at={loss.journal_ended_at} /> },
    { label: "Kernel log", value: loss.journal && <Lines text={loss.journal} /> },
    { label: "Console", value: loss.console && <Lines text={loss.console} /> },
  ];
  return (
    <Disclosure defaultOpen={open} title={loss.cause === "Unknown" ? "Machine lost, cause unknown" : `Machine lost. ${loss.cause}`}>
      <Facts items={facts.filter(({ value }) => value)} />
    </Disclosure>
  );
}
