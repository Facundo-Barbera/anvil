import { z } from "zod";
import type { LostJournal, Vitals, WorkerEnd } from "@anvil/protocol";

const amount = z.number().nonnegative();
const program = z.string().regex(/^[\w.:/+-]{1,32}$/);

const vitals: z.ZodType<Vitals> = z.object({
  memory: z.object({ freeMb: amount, totalMb: amount }),
  disk: z.object({ freeMb: amount, totalMb: amount }),
  load: amount,
  cpus: amount,
  processes: z.array(z.object({ name: program, memoryMb: amount })).max(5),
  oomKills: amount,
  lastOomKill: program.nullable(),
});

const journal: z.ZodType<LostJournal> = z.object({
  turn: z.int().positive(),
  endedAt: z.iso.datetime().nullable(),
  lines: z.string().max(10_000),
});

const workerEnd: z.ZodType<WorkerEnd> = z.enum(["out_of_memory", "crashed", "killed"]);

export const readVitals = (value: unknown) => vitals.safeParse(value).data;
export const readJournal = (value: unknown) => journal.safeParse(value).data ?? null;
export const readWorkerEnd = (value: unknown) => workerEnd.safeParse(value).data;
