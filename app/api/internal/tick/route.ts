import type { SweeperTick, SweptMachine } from "@/lib/contracts/pr10";
import { tickJobs } from "../jobs";
import { isSweeper } from "../sweeper";

export const maxDuration = 60;

const BODY_LIMIT = 256 * 1024;

const answer = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isMachine = (value: unknown): value is SweptMachine =>
  isRecord(value) &&
  typeof value.instance_id === "string" &&
  (value.thread_id === null || typeof value.thread_id === "string") &&
  typeof value.action === "string" &&
  typeof value.reason === "string" &&
  typeof value.succeeded === "boolean";

function readTick(text: string): SweeperTick | null {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) &&
      typeof value.occurred_at === "string" &&
      Array.isArray(value.machines) &&
      value.machines.every(isMachine)
      ? { occurred_at: value.occurred_at, machines: value.machines }
      : null;
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  if (!isSweeper(request.headers)) return answer({ code: "unauthorized" }, 401);
  const text = await request.text();
  if (Buffer.byteLength(text) > BODY_LIMIT) return answer({ code: "invalid_input" }, 413);
  const tick = readTick(text);
  if (!tick) return answer({ code: "invalid_input" }, 400);

  const jobs = tickJobs();
  const results = await Promise.allSettled(jobs.map((job) => job.run(tick)));
  const failed = jobs.filter((_, index) => results[index]?.status === "rejected");
  results.forEach((result, index) => {
    if (result.status === "rejected") console.error(`Tick job ${jobs[index]?.name}`, result.reason);
  });
  return failed.length
    ? answer({ code: "internal", failed: failed.map(({ name }) => name) }, 500)
    : answer({ ok: true });
}
