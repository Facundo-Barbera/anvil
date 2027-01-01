import "server-only";
import { call, row, rows } from "../database/client";
import { sql } from "../database/sql";
import { recordsOf, type RecipeRun } from "../recipes/runs";
import { threadUrl } from "../mcp/links";
import { readPlan } from "../plans/store";
import { whyNotAchieved } from "../threads/result";
import type { DeliveryOutput } from "../threads/types";
import { post, publicAddresses } from "./address";
import { isAllowedUrl, listEndpoints } from "./endpoints";
import { unseal } from "./seal";
import { decodeSecret, sign } from "./sign";

const SUMMARY_LENGTH = 300;

type ClaimedEvent = {
  id: string;
  endpoint_id: string;
  bot_id: string;
  type: string;
  occurred_at: string;
  thread_id: string | null;
  recipe_run_id: string | null;
  thread_title: string | null;
  thread_state: string;
  waiting_for: "approval" | null;
  state_version: number;
  attempt: number;
  url: string;
  routine_key_sealed: string | null;
  signing_secret_sealed: string;
};

type Attempt = { accepted: boolean; status: number | null; failure: string | null };

type Change = {
  detail: { response?: string; reason?: string; plan_version?: number; failure?: { message: string; delivery?: DeliveryOutput }; outputs?: { delivery?: DeliveryOutput } };
  thread: { follow: boolean | null; recipe_run_id: string | null; project: { name: string } | null };
};

function shorten(text: string) {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > SUMMARY_LENGTH ? `${line.slice(0, SUMMARY_LENGTH - 1)}…` : line;
}

type AboutThread = ClaimedEvent & { thread_id: string };

async function describe({ thread_id, state_version, thread_state }: AboutThread) {
  const change = await row<Change>("Loading the thread of a webhook", sql`
    select h.detail, json_build_object('follow', t.follow, 'recipe_run_id', t.recipe_run_id,
      'project', case when p.id is not null then json_build_object('name', p.name) end) as thread
    from thread_history h join threads t on t.id = h.thread_id left join projects p on p.id = t.project_id
    where h.thread_id = ${thread_id} and h.state_version = ${state_version}`);
  const { detail, thread } = change!;

  const { response, failure, reason, plan_version, outputs } = detail;
  const plan = plan_version ? await readPlan(thread_id, plan_version) : null;
  const notAchieved = thread_state === "done" ? whyNotAchieved(outputs ?? {}) : null;
  const text = notAchieved ?? response ?? failure?.message ?? reason ?? plan?.summary;
  const summary = text ? shorten(text) : null;
  const { recipe_run_id, project } = thread;
  const follow = thread.follow === true;
  return {
    project: project?.name ?? null,
    summary,
    delivery: outputs?.delivery ?? failure?.delivery ?? null,
    result: thread_state !== "done" ? null : notAchieved === null ? "achieved" : "not_achieved",
    follow,
    // Not achieved is a failure to whoever launched it. What a step did not achieve is for its run.
    wakes: follow || (notAchieved !== null && !recipe_run_id),
  };
}

// What the bot has to act on. Everything else is also sent, as news.
const WAKES = ["input.needed", "plan.ready", "recipe.failed", "thread.failed"];

const heading = ({ type, id, occurred_at }: ClaimedEvent, wakes = false) => ({
  type,
  id,
  wake: WAKES.includes(type) || ((type === "recipe.finished" || type === "thread.finished") && wakes),
  occurred_at: new Date(occurred_at).toISOString().replace(/\.\d+Z$/, "Z"),
});

async function recipeBody(event: ClaimedEvent, runId: string) {
  const run = (await row<RecipeRun & { project: { name: string } }>("Loading the run of a webhook", sql`
    select r.*, json_build_object('name', p.name) as project from recipe_runs r join projects p on p.id = r.project_id where r.id = ${runId}`))!;
  const waits = (await recordsOf([runId])).flatMap(({ job, name, state, options }) =>
    state === "pending" && "ask" in options ? [{ wait: `${job}/${name}`, ask: options.ask, for: options.for ?? "bot", choices: options.choices }] : [],
  );
  return JSON.stringify({
    ...heading(event, run.follow),
    recipe_run: {
      id: runId,
      recipe: run.recipe,
      project: run.project.name,
      state: event.thread_state,
      state_version: event.state_version,
      summary: run.failure ? shorten(run.failure) : null,
      outputs: run.outputs,
      follow: run.follow,
      waits,
    },
    next: { tool: "status", args: { recipe_run_id: runId } },
  });
}

function eventBody(event: AboutThread, { project, summary, delivery, result, follow, wakes }: Awaited<ReturnType<typeof describe>>) {
  return JSON.stringify({
    ...heading(event, wakes),
    thread: {
      id: event.thread_id,
      title: event.thread_title,
      project,
      url: threadUrl(event.thread_id),
      state: event.thread_state,
      waiting_for: event.waiting_for,
      state_version: event.state_version,
      result,
      summary,
      delivery,
      follow,
    },
    next: {
      tool: event.waiting_for === "approval" ? "plan" : "status",
      args: { thread_id: event.thread_id },
    },
  });
}

async function bodyOf(event: ClaimedEvent) {
  const { thread_id, recipe_run_id } = event;
  if (!thread_id) return recipeBody(event, recipe_run_id ?? "");
  return eventBody({ ...event, thread_id }, await describe({ ...event, thread_id }));
}

type Addressed = Pick<ClaimedEvent, "id" | "bot_id" | "url" | "routine_key_sealed" | "signing_secret_sealed">;

export async function send(event: Addressed, written: Promise<string>): Promise<Attempt> {
  if (!isAllowedUrl(event.url)) return { accepted: false, status: null, failure: "url_not_allowed" };
  const addresses = await publicAddresses(event.url);
  if (!addresses.length) return { accepted: false, status: null, failure: "no_public_address" };

  let authHeader: string | null;
  let secret: Buffer;
  try {
    authHeader = event.routine_key_sealed && unseal(event.routine_key_sealed, `${event.bot_id}:routine_key`);
    secret = decodeSecret(unseal(event.signing_secret_sealed, `${event.bot_id}:signing_secret`));
  } catch {
    return { accepted: false, status: null, failure: "unreadable_credentials" };
  }

  let body: string;
  try {
    body = await written;
  } catch {
    return { accepted: false, status: null, failure: "unreadable_thread" };
  }

  const timestamp = Math.floor(Date.now() / 1000);
  try {
    const status = await post(
      event.url,
      addresses,
      {
        ...(authHeader ? { Authorization: authHeader.includes(" ") ? authHeader : `Bearer ${authHeader}` } : {}),
        "Content-Type": "application/json",
        "webhook-id": event.id,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": sign(secret, event.id, timestamp, body),
      },
      body,
    );
    const accepted = status >= 200 && status < 300;
    return { accepted, status, failure: accepted ? null : "not_accepted" };
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "AbortError";
    return { accepted: false, status: null, failure: timedOut ? "timeout" : "unreachable" };
  }
}

export async function deliverDue() {
  const claimed = await call<ClaimedEvent[]>("claim_webhooks", { max_events: null }, "Claiming webhooks");

  // Every endpoint of a bot gets the same body, so it is written once for each event.
  const bodies = new Map<string, Promise<string>>();
  const outcomes = await Promise.all(
    claimed.map(async (event) => {
      const body = bodies.get(event.id) ?? bodyOf(event);
      bodies.set(event.id, body);
      // An endpoint that is refused before the body is needed does not read its failure.
      body.catch(() => {});
      const attempt = await send(event, body);
      return call<string | null>("settle_webhook", {
        event_id: event.id,
        settled_endpoint: event.endpoint_id,
        settled_attempt: event.attempt,
        accepted: attempt.accepted,
        response_status: attempt.status,
        failure: attempt.failure,
      }).catch(() => "unsettled");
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

type Undelivered = {
  id: string; endpoint_id: string; type: string; thread_id: string | null; recipe_run_id: string | null;
  occurred_at: string; attempts: number; last_status: number | null; last_error: string | null; settled_at: string;
};

const listUndelivered = (botIds: string[]) =>
  rows<Undelivered>("Listing undelivered webhooks", sql`
    select id, endpoint_id, type, thread_id, recipe_run_id, occurred_at, attempts, last_status, last_error, settled_at
    from webhook_outbox where delivery = 'undelivered' and bot_id = any(${botIds}) order by occurred_at desc`);

export async function listWebhooks(botIds: string[]) {
  const [endpoints, undelivered] = await Promise.all([listEndpoints(botIds), listUndelivered(botIds)]);
  return endpoints.map((endpoint) => ({
    ...endpoint,
    undelivered: undelivered.filter(
      ({ endpoint_id, settled_at }) =>
        endpoint_id === endpoint.id && Date.parse(settled_at) >= Date.parse(endpoint.updated_at),
    ),
  }));
}
