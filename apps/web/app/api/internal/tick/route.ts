import { z } from "zod";
import type { BuiltContainer, EndedMachine, EnvironmentBuild, LossEvidence, ObservedServer, Tick } from "@anvil/protocol";
import { checkAccess } from "@/lib/github/access-checks";
import { answer } from "@/lib/http";
import { emailNotices } from "@/lib/machines/notice-email";
import { recipesChanged } from "@/lib/recipes/advance";
import { connection } from "@/lib/router/server";
import { settleThreads } from "@/lib/threads/settling";
import { isMachines } from "../caller";

export const maxDuration = 300;

// Missing in what the machines function of the release before sends, until this one replaces it.
const why = { reason: z.string().nullable().default(null), no_room: z.string().nullable().default(null) };
const ended: z.ZodType<EndedMachine> = z.object({ id: z.string(), thread_id: z.string().nullable(), ...why });
const found = z.string().nullable();
const evidence: z.ZodType<LossEvidence> = z.object({
  state: found,
  reason: found,
  host_check: found,
  system_check: found,
  console: found,
});

const build: z.ZodType<EnvironmentBuild> = z.object({
  id: z.string(),
  key: z.string(),
  repository: z.string(),
  state: z.enum(["building", "ready", "failed"]),
  log: found,
  started_at: z.iso.datetime(),
});

const server: z.ZodType<ObservedServer> = z.object({
  project: z.uuid(),
  run: z.int(),
  on: z.boolean(),
  started_at: z.iso.datetime(),
  stopped_at: z.iso.datetime().nullable(),
  reason: found,
  address: z.url().optional(),
  address_ready: z.boolean().optional(),
});

const built: z.ZodType<BuiltContainer> = z.object({ container: z.string(), ok: z.boolean(), log: found, started_at: z.iso.datetime() });

const tick: z.ZodType<Tick> = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("review"),
    observed_at: z.iso.datetime(),
    machines: z.array(
      z.object({
        id: z.string(),
        thread_id: z.string().nullable(),
        runs_on: z.string().nullable(),
        state: z.enum(["starting", "running", "stopping", "stopped"]),
        started_at: z.iso.datetime(),
        ...why,
      }),
    ),
    ended: z.array(ended).default([]),
    direct: z.boolean().default(false),
  }),
  z.object({
    kind: z.literal("report"),
    changes: z.array(
      z.object({
        id: z.string(),
        thread_id: z.string(),
        action: z.enum(["stop", "destroy", "save", "give_up"]),
      }),
    ),
    losses: z.array(z.object({ id: z.string(), evidence })).default([]),
  }),
  z.object({ kind: z.literal("build"), build }),
  z.object({ kind: z.literal("environments"), repositories: z.array(z.string()) }),
  z.object({ kind: z.literal("servers"), servers: z.array(server) }),
  z.object({ kind: z.literal("container"), built }),
  z.object({ kind: z.literal("containers"), containers: z.array(z.string()) }),
]);

export async function POST(request: Request) {
  if (!isMachines(request.headers)) return answer({ code: "unauthorized" }, 401);
  const message = tick.safeParse(await request.json().catch(() => null));
  if (!message.success) return answer({ code: "invalid_input" }, 400);

  const connected = connection();
  if (message.data.kind !== "report") {
    return connected ? answer(await connected.cleanup(message.data)) : answer({ code: "not_connected" }, 503);
  }

  // After this answer the flows go on, the threads that wait get a machine, and the webhooks that are due go out.
  recipesChanged();
  const results = await Promise.allSettled([
    connected?.cleanup(message.data),
    emailNotices(),
    settleThreads(connected?.repositories ?? null),
    checkAccess(connected?.repositories ?? null),
  ]);
  const failures = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
  failures.forEach((reason) => console.error("Tick failed", reason));
  return failures.length ? answer({ code: "internal" }, 500) : answer({ ok: true });
}
