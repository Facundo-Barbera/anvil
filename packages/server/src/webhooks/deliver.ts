import "server-only";
import { call, row, rows } from "../database/client";
import { sql } from "../database/sql";
import { recordsOf, stepId, type RecipeRun } from "../recipes/runs";
import { runUrl, threadUrl } from "../mcp/links";
import { readPlan } from "../plans/store";
import { whyNotAchieved } from "../threads/result";
import type { Stall } from "@anvil/protocol";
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

const STALLS = ["thread.stalled", "thread.recovered", "recipe.stalled", "recipe.recovered"];
// What the bot has to act on. Everything else is also sent, as news.
const WAKES = ["input.needed", "plan.ready", "recipe.failed", "thread.failed", ...STALLS];

const heading = ({ type, id, occurred_at }: ClaimedEvent, wakes = false) => ({
  type,
  id,
  wake: WAKES.includes(type) || ((type === "recipe.finished" || type === "thread.finished") && wakes),
  occurred_at: new Date(occurred_at).toISOString().replace(/\.\d+Z$/, "Z"),
});

type Stalled = {
  detail: { since: string; actions?: Stall["actions"] };
  flow: { id: string; name: string; job: string | null; step: string | null } | null;
};

const lastOf = ({ tool, input, endedAt, times }: Stall["actions"][number]) =>
  `${endedAt ? "The last thing it did" : "It is still at"}: ${tool} ${input}${times > 1 ? `, ${times} times in a row` : ""}`;

// What a notice about something that stands still says more than every other event.
async function stallOf({ id, endpoint_id, type, occurred_at, thread_state }: ClaimedEvent) {
  if (!STALLS.includes(type)) return null;
  const { detail, flow } = (await row<Stalled>("Loading the stall of a webhook", sql`
    select o.detail, (select json_build_object('id', r.id, 'name', r.recipe, 'job', c.job, 'step', c.name)
      from threads t join recipe_runs r on r.id = t.recipe_run_id left join recipe_records c on c.run_id = r.id and c.thread_id = t.id
      where t.id = o.thread_id order by c.thread_version desc nulls last limit 1) as flow
    from webhook_outbox o where o.id = ${id} and o.endpoint_id = ${endpoint_id}`))!;
  const { since, actions } = detail;
  const minutes = Math.round((Date.parse(occurred_at) - Date.parse(since)) / 60_000);
  const last = actions?.at(-1);
  return {
    summary: shorten(
      type.endsWith(".stalled")
        ? `No progress for ${minutes} minutes. Nothing was stopped.${last ? ` ${lastOf(last)}` : ""}`
        : `${thread_state === "running" ? "It moves again" : `It is ${thread_state} now`}, after ${minutes} minutes without progress.`,
    ),
    stall: {
      last_progress_at: new Date(since).toISOString(),
      minutes,
      ...(actions && {
        last_actions: actions.map(({ tool, input, startedAt, endedAt, times }) => ({ tool, input, started_at: startedAt, ended_at: endedAt, times })),
      }),
      ...(flow && { flow: { id: flow.id, name: flow.name, step: flow.job && flow.step && stepId({ job: flow.job, name: flow.step }), url: runUrl(flow.id) } }),
    },
  };
}

type Standing = Awaited<ReturnType<typeof stallOf>>;

async function recipeBody(event: ClaimedEvent, runId: string, standing: Standing) {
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
      summary: standing?.summary ?? (run.failure ? shorten(run.failure) : null),
      outputs: run.outputs,
      follow: run.follow,
      waits,
    },
    ...(standing && { stall: standing.stall }),
    next: { tool: "status", args: { recipe_run_id: runId } },
  });
}

function eventBody(event: AboutThread, { project, summary, delivery, result, follow, wakes }: Awaited<ReturnType<typeof describe>>, standing: Standing) {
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
      summary: standing?.summary ?? summary,
      delivery,
      follow,
    },
    ...(standing && { stall: standing.stall }),
    next: {
      tool: event.waiting_for === "approval" ? "plan" : "status",
      args: { thread_id: event.thread_id },
    },
  });
}

async function bodyOf(event: ClaimedEvent) {
  const { thread_id, recipe_run_id } = event;
  const standing = await stallOf(event);
  if (!thread_id) return recipeBody(event, recipe_run_id ?? "", standing);
  return eventBody({ ...event, thread_id }, await describe({ ...event, thread_id }), standing);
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
