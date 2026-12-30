import { execFile } from "node:child_process";
import { readdir, readFile, statfs } from "node:fs/promises";
import { availableParallelism, freemem, loadavg, totalmem } from "node:os";
import { promisify } from "node:util";
import type { Vitals } from "@anvil/protocol";

const BIGGEST = 5;

const run = promisify(execFile);
const toMb = (bytes: number) => Math.floor(bytes / 2 ** 20);

// The memory of its own that each program holds. Its arguments and environment are never read.
async function biggestProcesses() {
  const ids = (await readdir("/proc")).filter((name) => /^\d+$/.test(name));
  const memory = new Map<string, number>();
  await Promise.all(
    ids.map(async (id) => {
      const status = await readFile(`/proc/${id}/status`, "utf8").catch(() => "");
      const kb = Number(/^RssAnon:\s+(\d+) kB$/m.exec(status)?.[1] ?? 0);
      const name = /^Name:\s+(.+)$/m.exec(status)?.[1]?.replace(/[^\w.:/+-]/g, "_").slice(0, 32);
      if (name && kb) memory.set(name, (memory.get(name) ?? 0) + kb);
    }),
  );
  return [...memory]
    .sort(([, a], [, b]) => b - a)
    .slice(0, BIGGEST)
    .map(([name, kb]) => ({ name, memoryMb: Math.round(kb / 1024) }));
}

let lastOomKill: Vitals["lastOomKill"] = null;
let namedAt = 0;

async function oomKills() {
  const count = Number(/^oom_kill (\d+)$/m.exec(await readFile("/proc/vmstat", "utf8"))?.[1] ?? 0);
  if (count > namedAt) {
    const { stdout } = await run("journalctl", ["-k", "-b", "-q", "-n", "1", "-o", "cat", "-g", "Killed process"]);
    lastOomKill = /Killed process \d+ \(([^)]+)\)/.exec(stdout)?.[1]?.replace(/[^\w.:/+-]/g, "_").slice(0, 32) ?? null;
    if (lastOomKill) namedAt = count;
  }
  return count;
}

// A heartbeat goes out even when the figures cannot be read.
export async function readVitals(): Promise<Vitals | null> {
  try {
    const [disk, processes, kills] = await Promise.all([statfs("/"), biggestProcesses(), oomKills().catch(() => 0)]);
    return {
      memory: { freeMb: toMb(freemem()), totalMb: toMb(totalmem()) },
      disk: { freeMb: toMb(disk.bavail * disk.bsize), totalMb: toMb(disk.blocks * disk.bsize) },
      load: Math.round((loadavg()[0] ?? 0) * 100) / 100,
      cpus: availableParallelism(),
      processes,
      oomKills: kills,
      lastOomKill,
    };
  } catch (error) {
    console.error(`The figures of the machine could not be read: ${error instanceof Error ? error.message : "unknown"}`);
    return null;
  }
}
