import { z } from "zod";
import { AGENT_MODEL, efforts, type LostJournal, type ModelCalls, type OfferedModels, type Vitals, type WorkerEnd } from "@anvil/protocol";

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

const count = z.int().nonnegative();

const modelCalls: z.ZodType<ModelCalls> = z.object({
  from: count,
  calls: z
    .array(
      z.object({
        kind: z.enum(["call", "compaction", "retry"]),
        model: z.string().regex(/^[\w.:/@<>[\]-]{1,120}$/).nullable(),
        inputTokens: count,
        cachedTokens: count,
        cacheWriteTokens: count.optional(),
        cacheWrite1hTokens: count.optional(),
        effort: z.enum(efforts).nullable().optional(),
        fast: z.boolean().optional(),
        fastRefused: z.string().max(80).nullable().optional(),
        outputTokens: count,
        thinkingTokens: count,
        waitMs: count,
        totalMs: count,
        endedAt: z.iso.datetime(),
        costUsd: amount.optional(),
      }),
    )
    .max(200),
});

const offeredModels: z.ZodType<OfferedModels> = z.object({
  models: z.array(z.object({ id: z.string().regex(AGENT_MODEL), name: z.string().min(1).max(200) })).max(1_000),
});

const workerEnd: z.ZodType<WorkerEnd> = z.enum(["out_of_memory", "crashed", "killed"]);

export const readVitals = (value: unknown) => vitals.safeParse(value).data;
export const readModelCalls = (value: unknown) => modelCalls.safeParse(value).data;
export const readOfferedModels = (value: unknown) => offeredModels.safeParse(value).data ?? null;
export const readJournal = (value: unknown) => journal.safeParse(value).data ?? null;
export const readWorkerEnd = (value: unknown) => workerEnd.safeParse(value).data;
