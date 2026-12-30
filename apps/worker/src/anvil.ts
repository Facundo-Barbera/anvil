import { writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import type {
  BootGrant,
  FinishReport,
  HeartbeatReply,
  Leaving,
  LostJournal,
  NewArtifact,
  NextReply,
  PlanCheck,
  Progress,
  StorageReply,
  Vitals,
} from "@anvil/protocol";

const TIMEOUT = 20_000;
// anvil also asks GitHub and AWS before it answers these.
const TURN_TIMEOUT = 60_000;
const FINISH_TIMEOUT = 290_000;
const LEAVE_TIMEOUT = 60_000;
const ATTEMPTS = 6;

export const TOKEN_FILE = "/run/anvil/token.json";

export class Refused extends Error {}

// For what can arrive twice and still happens once.
async function surely<T>(ask: () => Promise<T>) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await ask();
    } catch (error) {
      if (error instanceof Refused || attempt === ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
    }
  }
}

async function post(url: URL, token: string, body?: unknown, timeout = TIMEOUT) {
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(timeout),
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  if (response.ok) return response;
  const message = `anvil answered ${response.status} to ${url.pathname}`;
  throw response.status < 500 ? new Refused(message) : new Error(message);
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
    async heartbeat(workerToken: string, step: number, delivered: string[], vitals: Vitals | null) {
      return (await (await post(endpoint("heartbeat"), workerToken, { step, delivered, vitals })).json()) as HeartbeatReply;
    },
    async next(workerToken: string, vitals: Vitals | null) {
      return (await (await post(endpoint("next"), workerToken, { messages: true, vitals }, TURN_TIMEOUT)).json()) as NextReply;
    },
    async storage(workerToken: string) {
      const reply = await surely(async () => (await (await post(endpoint("storage"), workerToken)).json()) as StorageReply);
      return { ...reply, expiration: new Date(reply.expiration) };
    },
    async checkPlan(workerToken: string, plan: Record<string, unknown>) {
      return (await (await post(endpoint("plan"), workerToken, plan)).json()) as PlanCheck;
    },
    async artifact(workerToken: string, artifact: NewArtifact) {
      await post(endpoint("artifact"), workerToken, artifact);
    },
    async progress(workerToken: string, progress: Progress) {
      await post(endpoint("progress"), workerToken, progress);
    },
    async journal(workerToken: string, journal: LostJournal) {
      await post(endpoint("journal"), workerToken, journal);
    },
    async leave(token: string, leaving: Leaving = {}) {
      await post(endpoint("leave"), token, leaving, LEAVE_TIMEOUT);
      await rm(TOKEN_FILE, { force: true });
    },
    async finish(workerToken: string, report: FinishReport) {
      await surely(() => post(endpoint("finish"), workerToken, report, FINISH_TIMEOUT));
    },
  };
}
