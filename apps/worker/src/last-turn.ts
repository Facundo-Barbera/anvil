import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { kernelLines, type LostJournal } from "@anvil/protocol";
import { journal } from "./journal.js";

// On the disk while a turn is open. A worker that finds one from an earlier boot is on a machine that was lost.
const TURN_FILE = "/var/lib/anvil/turn.json";

type OpenTurn = { turn: number; boot: string; pid: number };

const thisBoot = async () => (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim().replaceAll("-", "");

export async function turnStarted(turn: number) {
  const open: OpenTurn = { turn, boot: await thisBoot(), pid: process.pid };
  await mkdir(path.dirname(TURN_FILE), { recursive: true });
  await writeFile(TURN_FILE, JSON.stringify(open), { flush: true, mode: 0o600 });
}

export const turnEnded = () => rm(TURN_FILE, { force: true });

export const openTurn = async (): Promise<OpenTurn | null> =>
  readFile(TURN_FILE, "utf8").then((text) => JSON.parse(text) as OpenTurn).catch(() => null);

export async function interruptedTurn() {
  const open = await openTurn();
  return open && open.boot !== (await thisBoot()) ? open : null;
}

export function journalOf({ turn, boot }: OpenTurn): LostJournal {
  const microseconds = Number(/"__REALTIME_TIMESTAMP":"(\d+)"/.exec(journal("-b", boot, "-n", "1", "-o", "json"))?.[1]);
  return {
    turn,
    endedAt: microseconds ? new Date(microseconds / 1000).toISOString() : null,
    lines: kernelLines(journal("-b", boot, "-k", "-n", "2000", "-o", "short-monotonic")),
  };
}
