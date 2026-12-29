import { z } from "zod";
import type { Tick } from "@anvil/protocol";
import { emailNotices } from "@/lib/machines/notice-email";
import { connection } from "@/lib/router/server";
import { deliverDue } from "@/lib/webhooks/deliver";
import { isMachines } from "../caller";

export const maxDuration = 60;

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
      }),
    ),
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
  }),
]);

const answer = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
  if (!isMachines(request.headers)) return answer({ code: "unauthorized" }, 401);
  const message = tick.safeParse(await request.json().catch(() => null));
  if (!message.success) return answer({ code: "invalid_input" }, 400);

  const connected = connection();
  if (message.data.kind === "review") {
    return connected ? answer(await connected.cleanup(message.data)) : answer({ code: "not_connected" }, 503);
  }

  const results = await Promise.allSettled([
    connected?.cleanup(message.data).then(() => connected.router.dispatch()),
    deliverDue(),
    emailNotices(),
  ]);
  const failures = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
  failures.forEach((reason) => console.error("Tick failed", reason));
  return failures.length ? answer({ code: "internal" }, 500) : answer({ ok: true });
}
