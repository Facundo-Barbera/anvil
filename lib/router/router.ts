import { createHash } from "node:crypto";
import type {
  BootData,
  ClaudeSecretAccess,
  MachineLauncher,
  RoutedThread,
  RunningThread,
  ThreadMachines,
  ThreadQueue,
  ThreadStorageAccess,
  TurnPlans,
} from "@/lib/contracts/pr9";
import { RepositoryError } from "@/lib/github/errors";
import type { RepositoryAccess } from "@/lib/github/service";
import type { Delivery, Failure, FailureCode, FinishReport, SaveGrant, TurnGrant } from "@/worker/src/protocol";
import { BOOT_WINDOW, MINUTE, RUNNING_LIMIT, TIME_LIMITS } from "./limits";
import { ticketOffice, type TicketKind } from "./tickets";

const AFTER_TURN = 40 * MINUTE;
const SAVE_WINDOW = 60 * MINUTE;
const RATE_LIMIT_PAUSE = 15 * MINUTE;
const BODY_LIMIT = 1024 * 1024;

type RouterOptions = {
  ticketKey: string;
  queue: ThreadQueue;
  machines: MachineLauncher;
  claude: ClaudeSecretAccess;
  storage: ThreadStorageAccess;
  boots: BootData;
  lifecycle: ThreadMachines;
  repositories: RepositoryAccess | null;
  plans: TurnPlans;
};

const WORKER_FAILURES = new Set<FailureCode>(["boot_failed", "agent_error", "time_limit", "rate_limited"]);

const after = (ms: number) => new Date(Date.now() + ms);

const answer = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const bearer = (request: Request) =>
  /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";

const unauthorized = () => answer({ code: "unauthorized" }, 401);

function readDelivery(value: unknown): Delivery | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { commit, error } = value as { commit?: unknown; error?: unknown };
  if (typeof commit === "string") return { commit };
  return typeof error === "string" ? { error: error.slice(0, 2000) } : undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

async function readBody(request: Request) {
  const text = await request.text();
  if (Buffer.byteLength(text) > BODY_LIMIT) return { tooLarge: true, value: null };
  try {
    return { tooLarge: false, value: JSON.parse(text) as unknown };
  } catch {
    return { tooLarge: false, value: null };
  }
}

function readReport(value: unknown): FinishReport | null {
  if (typeof value !== "object" || value === null) return null;
  const report = value as Partial<{
    outcome: string;
    response: unknown;
    delivery: unknown;
    plan: unknown;
    failure: Partial<Failure>;
  }>;
  if (report.outcome === "done") {
    return typeof report.response === "string" && report.response.trim()
      ? { outcome: "done", response: report.response, delivery: readDelivery(report.delivery) }
      : null;
  }
  if (report.outcome === "planned") {
    return isRecord(report.plan) ? { outcome: "planned", plan: report.plan } : null;
  }
  const { code, message, resetsAt } = report.failure ?? {};
  if (report.outcome !== "failed" || typeof message !== "string") return null;
  if (!code || !WORKER_FAILURES.has(code)) return null;
  return {
    outcome: "failed",
    failure: { code, message: message.slice(0, 2000), ...(typeof resetsAt === "string" ? { resetsAt } : {}) },
  };
}

function pauseEnd(resetsAt: string | undefined) {
  const reset = resetsAt ? Date.parse(resetsAt) : NaN;
  return reset > Date.now() ? new Date(reset) : after(RATE_LIMIT_PAUSE);
}

export function createRouter({
  ticketKey,
  queue,
  machines,
  claude,
  storage,
  boots,
  lifecycle,
  repositories,
  plans,
}: RouterOptions) {
  const tickets = ticketOffice(ticketKey);

  const ticketFrom = (request: Request, kind: TicketKind) => tickets.read(kind, bearer(request));

  const refusal = (thread: RoutedThread): Failure | null => {
    if (thread.access !== "none" && !repositories) {
      return { code: "access_unavailable", message: "Repository access is not available yet" };
    }
    if (!machines.supports(thread.profile)) {
      return { code: "profile_unavailable", message: `The ${thread.profile} profile is not available yet` };
    }
    return null;
  };

  async function dispatch() {
    for (;;) {
      const until = after(BOOT_WINDOW);
      const thread = await queue.reserve({ limit: RUNNING_LIMIT, until });
      if (!thread) return;

      const refused = refusal(thread);
      if (refused) {
        await queue.fail(thread.id, thread.stateVersion, refused);
        continue;
      }

      try {
        const { outcome } = await lifecycle.resume(thread.id, TIME_LIMITS[thread.profile]);
        if (outcome === "launch") {
          await machines.launch({
            threadId: thread.id,
            profile: thread.profile,
            userData: await boots.issue(thread.id, "turn"),
          });
        } else if (outcome === "time_limit") {
          await queue.fail(thread.id, thread.stateVersion, {
            code: "time_limit",
            message: "The thread has used all its running time",
          });
        } else if (outcome === "wait") {
          await queue.release(thread.id, thread.stateVersion);
          return;
        }
      } catch (error) {
        await queue.release(thread.id, thread.stateVersion);
        throw error;
      }
    }
  }

  const files = { bucket: storage.bucket, region: storage.region };

  async function repositoryFor(thread: RunningThread) {
    if (thread.access === "none") return null;
    if (!repositories) throw new RepositoryError("access_not_allowed", "Repository access is not available yet");
    return repositories.grant(thread.id);
  }

  async function deliver(threadId: string, stateVersion: number, delivery: Delivery | undefined) {
    if (!delivery || !(await queue.heartbeat(threadId, stateVersion))) return {};
    if ("error" in delivery) return { delivery: { status: "failed", message: delivery.error } };
    try {
      if (!repositories) throw new RepositoryError("access_not_allowed", "Repository access is not available yet");
      const result = await repositories.deliver(threadId, delivery.commit);
      if (result.status === "kept") return { delivery: result };
      const { pullRequestUrl, ...published } = result;
      return { delivery: { ...published, pull_request_url: pullRequestUrl } };
    } catch (error) {
      const known = error instanceof RepositoryError;
      if (!known) console.error("Delivery failed", error instanceof Error ? error.message : "unknown");
      return {
        delivery: {
          status: "failed",
          commit: delivery.commit,
          code: known ? error.code : "internal",
          message: known ? error.message : "The commits could not be delivered",
        },
      };
    }
  }

  async function grantTurn(thread: RunningThread): Promise<TurnGrant | null> {
    let repository: TurnGrant["repository"];
    try {
      repository = await repositoryFor(thread);
    } catch (error) {
      await queue.fail(thread.id, thread.stateVersion, {
        code: "access_unavailable",
        message: error instanceof RepositoryError ? error.message : "The repository could not be reached",
      });
      return null;
    }
    try {
      const [limitMs, credentials] = await Promise.all([
        lifecycle.remainingMs(thread.id, TIME_LIMITS[thread.profile]),
        claude.issue(thread.id),
      ]);
      const ticket = { threadId: thread.id, stateVersion: thread.stateVersion };
      return {
        purpose: "turn",
        profile: thread.profile,
        threadId: thread.id,
        turnId: thread.turnId,
        prompt: thread.prompt,
        model: thread.model,
        limitMs,
        plan: thread.needsApproval ? { schema: plans.schema() } : null,
        repository,
        workerToken: tickets.issue("worker", ticket, after(limitMs + AFTER_TURN)),
        storage: files,
        claude: { secretId: claude.secretId, region: claude.region, credentials },
      };
    } catch {
      await queue.fail(thread.id, thread.stateVersion, {
        code: "boot_failed",
        message: "The machine could not get access to the Claude token",
      });
      return null;
    }
  }

  async function bootToSave(request: Request) {
    const ticket = ticketFrom(request, "save");
    if (!ticket) return unauthorized();
    const codeHash = createHash("sha256").update(bearer(request)).digest("hex");
    const saving = await queue.startSave(ticket.threadId, ticket.stateVersion, codeHash);
    if (!saving) return unauthorized();
    const grant: SaveGrant = {
      purpose: "save",
      threadId: ticket.threadId,
      turnId: saving.turnId,
      workerToken: tickets.issue("worker", ticket, after(SAVE_WINDOW)),
      storage: files,
    };
    return answer(grant);
  }

  async function boot(request: Request) {
    const ticket = ticketFrom(request, "boot");
    if (!ticket) return bootToSave(request);
    const thread = await queue.start(ticket.threadId, ticket.stateVersion);
    if (!thread) return unauthorized();
    const grant = await grantTurn(thread);
    return grant ? answer(grant) : answer({ code: "internal" }, 409);
  }

  async function next(request: Request) {
    const ticket = ticketFrom(request, "worker");
    if (!ticket) return unauthorized();
    const current = await queue.current(ticket.threadId);
    if (!current) return unauthorized();
    const thread =
      current.stateVersion > ticket.stateVersion
        ? await queue.start(ticket.threadId, current.stateVersion)
        : null;
    return answer({ turn: thread ? await grantTurn(thread) : null });
  }

  async function threadStorage(request: Request) {
    const ticket = ticketFrom(request, "worker");
    if (!ticket) return unauthorized();
    return answer(await storage.issue(ticket.threadId));
  }

  async function heartbeat(request: Request) {
    const ticket = ticketFrom(request, "worker");
    if (!ticket) return unauthorized();
    return answer({ continue: await queue.heartbeat(ticket.threadId, ticket.stateVersion) });
  }

  async function plan(request: Request) {
    const ticket = ticketFrom(request, "worker");
    if (!ticket) return unauthorized();
    if (!(await queue.heartbeat(ticket.threadId, ticket.stateVersion))) return unauthorized();
    const { tooLarge, value } = await readBody(request);
    if (tooLarge) return answer({ code: "invalid_input" }, 413);
    if (!isRecord(value)) return answer({ code: "invalid_input" }, 400);
    return answer({ errors: plans.check(ticket.threadId, value) });
  }

  async function finish(request: Request) {
    const worker = ticketFrom(request, "worker");
    const ticket = worker ?? ticketFrom(request, "boot");
    if (!ticket) return unauthorized();
    const { tooLarge, value } = await readBody(request);
    if (tooLarge) return answer({ code: "invalid_input" }, 413);
    const report = readReport(value);
    if (!report) return answer({ code: "invalid_input" }, 400);
    const refusedToStart = report.outcome === "failed" && report.failure.code === "boot_failed";
    if (!worker && !refusedToStart) return unauthorized();

    const { threadId, stateVersion } = ticket;
    if (report.outcome === "planned") {
      const errors = await plans.submit(threadId, stateVersion, report.plan);
      if (errors.length) {
        await queue.fail(threadId, stateVersion, {
          code: "agent_error",
          message: `The proposal was refused: ${errors.map(({ message }) => message).join("; ")}`.slice(0, 2000),
        });
      }
    } else if (report.outcome === "done") {
      const current = await queue.current(threadId);
      if (current?.stateVersion === stateVersion && current.needsApproval) {
        await queue.fail(threadId, stateVersion, {
          code: "agent_error",
          message: "The agent ended without a proposal, and this thread needs one approved first",
        });
      } else {
        const outputs = await deliver(threadId, stateVersion, report.delivery);
        await queue.finish(threadId, stateVersion, report.response, outputs);
      }
    } else {
      if (report.failure.code === "rate_limited") await queue.hold(pauseEnd(report.failure.resetsAt));
      await queue.fail(threadId, stateVersion, report.failure);
    }
    await lifecycle
      .turnEnded(threadId)
      .catch(() => console.error("The machine was not marked as idle"));
    await dispatch().catch(() => console.error("A machine could not be started"));
    return answer({ ok: true });
  }

  const job = { name: "dispatch", run: () => dispatch() };

  return { dispatch, job, boot, next, storage: threadStorage, heartbeat, plan, finish };
}
