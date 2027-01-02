import { writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { askDirect } from "@anvil/protocol";
import type {
  BootGrant,
  DeliveryDelayed,
  Direct,
  FinishReply,
  FinishReport,
  HeartbeatReply,
  Leaving,
  LostJournal,
  ModelCalls,
  NewArtifact,
  NextReply,
  OfferedModels,
  PlanCheck,
  Progress,
  Stall,
  StorageReply,
  TurnBeat,
  Vitals,
  WaitingBeat,
} from "@anvil/protocol";

const TIMEOUT = 20_000;
// anvil also asks GitHub and AWS before it answers these.
export const TURN_TIMEOUT = 60_000;
const FINISH_TIMEOUT = 290_000;
const LEAVE_TIMEOUT = 60_000;
const LONGEST_PAUSE = 30_000;
// Said by what stands before anvil, about this moment and not about the question.
const PASSING = new Set([403, 408, 425, 429]);

export const TOKEN_FILE = "/run/anvil/token.json";

export class Refused extends Error {}

// The commits are not delivered yet, and the message says why.
class Delayed extends Error {}

// Longer after each failure, and never the same for two workers, so that they do not all ask in the moment anvil is back.
export const pauseAfter = (failures: number) => Math.min(LONGEST_PAUSE, 1000 * 2 ** failures) * (0.5 + Math.random() / 2);

export const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// For what can arrive twice and still happens once. It goes on until anvil answers, however long it is away: the work of a
// turn is on this machine, and nobody else can report it.
export async function surely<T>(ask: () => Promise<T>) {
  for (let failures = 1; ; failures++) {
    try {
      return await ask();
    } catch (error) {
      if (error instanceof Refused) throw error;
      // What is slow gets slower when it is asked again soon.
      const wait = pauseAfter(error instanceof Delayed ? Infinity : failures);
      console.error(`${error instanceof Error ? error.message : "Unknown error"}. Asking again in ${Math.round(wait / 1000)} s`);
      await pause(wait);
    }
  }
}

export async function post(url: URL, token: string, body?: unknown, timeout = TIMEOUT) {
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(timeout),
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  if (response.ok) return response;
  const said = (await response.json().catch(() => null)) as Partial<DeliveryDelayed> | null;
  if (said?.code === "delivery_delayed") throw new Delayed(said.message);
  const message = `anvil answered ${response.status} to ${url.pathname}`;
  throw response.status < 500 && !PASSING.has(response.status) ? new Refused(message) : new Error(message);
}

export function anvilClient(address: string) {
  const base = new URL(address);
  if (base.protocol !== "https:") throw new Error("anvil must be reached over HTTPS");
  const endpoint = (name: string) => new URL(`/api/worker/${name}`, base);

  return {
    keep(token: string) {
      writeFileSync(TOKEN_FILE, JSON.stringify({ address, token }), { mode: 0o600 });
    },
    async boot(code: string) {
      return surely(async () => (await (await post(endpoint("boot"), code, {}, TURN_TIMEOUT)).json()) as BootGrant);
    },
    async heartbeat(workerToken: string, step: number, delivered: string[], removed: string[], modelCalls: ModelCalls, vitals: Vitals | null) {
      return (await (await post(endpoint("heartbeat"), workerToken, { choices: true, step, delivered, removed, modelCalls, vitals })).json()) as HeartbeatReply;
    },
    async next(workerToken: string, vitals: Vitals | null) {
      return (await (await post(endpoint("next"), workerToken, { direct: true, choices: true, vitals }, TURN_TIMEOUT)).json()) as NextReply;
    },
    async storage(workerToken: string) {
      const reply = await surely(async () => (await (await post(endpoint("storage"), workerToken)).json()) as StorageReply);
      return { ...reply, expiration: new Date(reply.expiration) };
    },
    async checkPlan(workerToken: string, plan: Record<string, unknown>) {
      return surely(async () => (await (await post(endpoint("plan"), workerToken, plan)).json()) as PlanCheck);
    },
    async artifact(workerToken: string, artifact: NewArtifact) {
      await surely(() => post(endpoint("artifact"), workerToken, artifact));
    },
    async models(workerToken: string, offered: OfferedModels) {
      await post(endpoint("models"), workerToken, offered);
    },
    async progress(workerToken: string, progress: Progress) {
      await post(endpoint("progress"), workerToken, progress);
    },
    // As the agent reads it. anvil decides which flows this thread can see.
    async history(workerToken: string, wanted: unknown) {
      return (await post(endpoint("history"), workerToken, wanted)).text();
    },
    // Not asked again by itself, because each save makes a version.
    async mockups(workerToken: string, wanted: Record<string, unknown>) {
      return (await (await post(endpoint("mockups"), workerToken, wanted, TURN_TIMEOUT)).json()) as Record<string, unknown>;
    },
    // Only the first one is kept, and nobody else can send it.
    async journal(workerToken: string, journal: LostJournal) {
      await surely(() => post(endpoint("journal"), workerToken, journal));
    },
    async leave(token: string, leaving: Leaving = {}) {
      await surely(() => post(endpoint("leave"), token, leaving, LEAVE_TIMEOUT));
      await rm(TOKEN_FILE, { force: true });
    },
    // onDelay hears each reason once.
    async finish(workerToken: () => string, report: FinishReport, onDelay: (why: string) => Promise<void>) {
      const heard = new Set<string>();
      return surely(async () => {
        try {
          return (await (await post(endpoint("finish"), workerToken(), report, FINISH_TIMEOUT)).json()) as FinishReply;
        } catch (error) {
          if (error instanceof Delayed && !heard.has(error.message)) {
            heard.add(error.message);
            await onDelay(error.message);
          }
          throw error;
        }
      });
    },
  };
}

// What a worker asks all the time, without the website. Null or false when it got no answer, or not the one it needs: then
// the website is asked, which decides.
export function databaseClient(direct: Direct) {
  async function ask<T>(name: Parameters<typeof askDirect>[1], args: Record<string, unknown>) {
    try {
      const response = await askDirect(direct, name, args, TIMEOUT);
      if (response.ok) return (await response.json()) as T | null;
      console.error(`The database answered ${response.status} to ${name}`);
    } catch (error) {
      console.error(`The database did not answer ${name}: ${error instanceof Error ? error.message : "unknown"}`);
    }
    return null;
  }
  return {
    key: direct.key,
    beat: (turn: number, step: number, vitals: Vitals | null) =>
      ask<TurnBeat>("worker_beat", { p_state_version: turn, p_step: step, p_vitals: vitals }),
    wait: (turn: number, vitals: Vitals | null) => ask<WaitingBeat>("worker_beat", { p_state_version: turn, p_vitals: vitals }),
    progress: async (turn: number, { from, parts }: Progress) =>
      (await ask<boolean>("worker_progress", { p_state_version: turn, p_from: from, p_parts: parts })) === true,
    stall: async (turn: number, stall: Stall | null) => (await ask<boolean>("worker_stall", { p_state_version: turn, p_stall: stall })) === true,
  };
}
