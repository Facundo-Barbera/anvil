import { z } from "zod";
import { efforts, openCodeModel, type AgentModel, type LostJournal, type ModelCalls, type Vitals, type WorkerEnd } from "@anvil/protocol";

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
        costUsd: amount.optional(),
        outputTokens: count,
        thinkingTokens: count,
        waitMs: count,
        totalMs: count,
        endedAt: z.iso.datetime(),
      }),
    )
    .max(200),
});

// The name can be anything that a provider calls its model.
const offeredModels: z.ZodType<AgentModel[]> = z.array(z.object({ id: z.string().regex(openCodeModel).max(120), name: z.string().trim().min(1).max(120) })).max(500);

const workerEnd: z.ZodType<WorkerEnd> = z.enum(["out_of_memory", "crashed", "killed"]);

export const readVitals = (value: unknown) => vitals.safeParse(value).data;
export const readModelCalls = (value: unknown) => modelCalls.safeParse(value).data;
export const readOfferedModels = (value: unknown) => z.object({ models: offeredModels }).safeParse(value).data?.models;
export const readJournal = (value: unknown) => journal.safeParse(value).data ?? null;
export const readWorkerEnd = (value: unknown) => workerEnd.safeParse(value).data;
