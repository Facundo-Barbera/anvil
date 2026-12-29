import "server-only";
import { adminClient } from "../supabase/admin";
import { isAllowedUrl } from "./endpoints";
import { unseal } from "./seal";
import { decodeSecret, sign } from "./sign";

const TIMEOUT_MS = 10_000;

type ClaimedEvent = {
  id: string;
  bot_id: string;
  type: string;
  occurred_at: string;
  thread_id: string;
  thread_title: string | null;
  thread_state: string;
  waiting_for: "approval" | "reply" | null;
  state_version: number;
  attempt: number;
  url: string;
  routine_key_sealed: string;
  signing_secret_sealed: string;
};

type Attempt = { accepted: boolean; status: number | null; failure: string | null };

function eventBody(event: ClaimedEvent) {
  return JSON.stringify({
    type: event.type,
    id: event.id,
    occurred_at: new Date(event.occurred_at).toISOString().replace(/\.\d+Z$/, "Z"),
    thread: {
      id: event.thread_id,
      title: event.thread_title,
      state: event.thread_state,
      waiting_for: event.waiting_for,
      state_version: event.state_version,
    },
    next: {
      tool: event.waiting_for === "approval" ? "plan" : "status",
      args: { thread_id: event.thread_id },
    },
  });
}

async function send(event: ClaimedEvent): Promise<Attempt> {
  if (!isAllowedUrl(event.url)) return { accepted: false, status: null, failure: "url_not_allowed" };

  let routineKey: string;
  let secret: Buffer;
  try {
    routineKey = unseal(event.routine_key_sealed, `${event.bot_id}:routine_key`);
    secret = decodeSecret(unseal(event.signing_secret_sealed, `${event.bot_id}:signing_secret`));
  } catch {
    return { accepted: false, status: null, failure: "unreadable_credentials" };
  }

  const body = eventBody(event);
  const timestamp = Math.floor(Date.now() / 1000);
  try {
    const response = await fetch(event.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${routineKey}`,
        "Content-Type": "application/json",
        "webhook-id": event.id,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": sign(secret, event.id, timestamp, body),
      },
      body,
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await response.body?.cancel().catch(() => undefined);

    const accepted = response.status === 200;
    return { accepted, status: response.status, failure: accepted ? null : "not_accepted" };
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    return { accepted: false, status: null, failure: timedOut ? "timeout" : "unreachable" };
  }
}

export async function deliverDue(maxEvents = 20) {
  const admin = adminClient();
  const { data, error } = await admin.rpc("claim_webhooks", { max_events: maxEvents });
  if (error) throw new Error(`Claiming webhooks failed: ${error.code}`);

  const outcomes = await Promise.all(
    (data as ClaimedEvent[]).map(async (event) => {
      const attempt = await send(event);
      const settled = await admin.rpc("settle_webhook", {
        event_id: event.id,
        settled_attempt: event.attempt,
        accepted: attempt.accepted,
        response_status: attempt.status,
        failure: attempt.failure,
      });
      return settled.error ? "unsettled" : (settled.data as string | null);
    }),
  );

  const count = (outcome: string) => outcomes.filter((value) => value === outcome).length;
  return {
    claimed: outcomes.length,
    delivered: count("delivered"),
    retrying: count("pending"),
    undelivered: count("undelivered"),
    unsettled: count("unsettled"),
  };
}

export async function listUndelivered(limit = 50) {
  const { data, error } = await adminClient()
    .from("webhook_outbox")
    .select("id, bot_id, type, thread_id, occurred_at, attempts, last_status, last_error")
    .eq("delivery", "undelivered")
    .order("occurred_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(`Listing undelivered webhooks failed: ${error.code}`);
  return data;
}
