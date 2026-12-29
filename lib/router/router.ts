import type {
  ClaudeSecretAccess,
  MachineLauncher,
  RoutedThread,
  ThreadQueue,
  WorkerRelease,
} from "@/lib/contracts/pr9";
import type { BootGrant, Failure, FailureCode, FinishReport } from "@/worker/src/protocol";
import { MINUTE, RUNNING_LIMIT, TIME_LIMITS } from "./limits";
import { ticketOffice, type TicketKind } from "./tickets";
import { userData } from "./user-data";

const BOOT_WINDOW = 10 * MINUTE;
const REPORT_GRACE = 10 * MINUTE;
const RATE_LIMIT_PAUSE = 15 * MINUTE;
const BODY_LIMIT = 1024 * 1024;

type RouterOptions = {
  url: string;
  ticketKey: string;
  queue: ThreadQueue;
  machines: MachineLauncher;
  claude: ClaudeSecretAccess;
  release: WorkerRelease;
};

const WORKER_FAILURES = new Set<FailureCode>(["boot_failed", "agent_error", "time_limit", "rate_limited"]);

const after = (ms: number) => new Date(Date.now() + ms);

const answer = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const unauthorized = () => answer({ code: "unauthorized" }, 401);

function readReport(value: unknown): FinishReport | null {
  if (typeof value !== "object" || value === null) return null;
  const report = value as Partial<{ outcome: string; response: unknown; failure: Partial<Failure> }>;
  if (report.outcome === "done") {
    return typeof report.response === "string" && report.response.trim()
      ? { outcome: "done", response: report.response }
      : null;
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

export function createRouter({ url, ticketKey, queue, machines, claude, release }: RouterOptions) {
  const tickets = ticketOffice(ticketKey);

  const ticketFrom = (request: Request, kind: TicketKind) => {
    const token = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
    return token ? tickets.read(kind, token) : null;
  };

  const refusal = (thread: RoutedThread): Failure | null => {
    if (thread.access !== "none") {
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

      const ticket = { threadId: thread.id, stateVersion: thread.stateVersion };
      try {
        await machines.launch({
          ...ticket,
          profile: thread.profile,
          userData: userData({
            url,
            code: tickets.issue("boot", ticket, until),
            release: await release.current(),
          }),
        });
      } catch (error) {
        await queue.release(thread.id, thread.stateVersion);
        throw error;
      }
    }
  }

  async function boot(request: Request) {
    const ticket = ticketFrom(request, "boot");
    if (!ticket) return unauthorized();
    const thread = await queue.start(ticket.threadId, ticket.stateVersion);
    if (!thread) return unauthorized();

    const limitMs = TIME_LIMITS[thread.profile];
    try {
      const grant: BootGrant = {
        threadId: thread.id,
        prompt: thread.prompt,
        model: thread.model,
        limitMs,
        workerToken: tickets.issue(
          "worker",
          { threadId: thread.id, stateVersion: thread.stateVersion },
          after(limitMs + REPORT_GRACE),
        ),
        claude: {
          secretId: claude.secretId,
          region: claude.region,
          credentials: await claude.issue(thread.id),
        },
      };
      return answer(grant);
    } catch {
      await queue.fail(thread.id, thread.stateVersion, {
        code: "boot_failed",
        message: "The machine could not get access to the Claude token",
      });
      return answer({ code: "internal" }, 409);
    }
  }

  async function heartbeat(request: Request) {
    const ticket = ticketFrom(request, "worker");
    if (!ticket) return unauthorized();
    return answer({ continue: await queue.heartbeat(ticket.threadId, ticket.stateVersion) });
  }

  async function finish(request: Request) {
    const worker = ticketFrom(request, "worker");
    const ticket = worker ?? ticketFrom(request, "boot");
    if (!ticket) return unauthorized();
    const text = await request.text();
    if (Buffer.byteLength(text) > BODY_LIMIT) return answer({ code: "invalid_input" }, 413);

    let report: FinishReport | null = null;
    try {
      report = readReport(JSON.parse(text));
    } catch {
      report = null;
    }
    if (!report) return answer({ code: "invalid_input" }, 400);
    const refusedToStart = report.outcome === "failed" && report.failure.code === "boot_failed";
    if (!worker && !refusedToStart) return unauthorized();

    if (report.outcome === "done") {
      await queue.finish(ticket.threadId, ticket.stateVersion, report.response);
    } else {
      if (report.failure.code === "rate_limited") await queue.hold(pauseEnd(report.failure.resetsAt));
      await queue.fail(ticket.threadId, ticket.stateVersion, report.failure);
    }
    await dispatch().catch(() => console.error("A machine could not be started"));
    return answer({ ok: true });
  }

  return { dispatch, boot, heartbeat, finish };
}
