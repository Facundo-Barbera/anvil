import { createHash } from "node:crypto";
import type { Boot } from "@anvil/protocol";
import { TEST_SESSION } from "@/lib/access";
import type { ArtifactStore } from "@/lib/artifacts";
import type { EnvironmentStore } from "@/lib/environments";
import { directAccess } from "@/lib/direct";
import { agentNames, defaultAgent, defaultChoice, readChoice, RepositoryError, setupSteps, type ModelChoice } from "@anvil/protocol";
import type { RepositoryAccess } from "@/lib/github/service";
import { answer, bearer, isRecord, password } from "@/lib/http";
import { MachineRefused, NoRoom, type MachinesControl } from "@/lib/machines/control";
import { passingReason } from "@/lib/passing";
import { checksAnvil } from "@/lib/plans/last-check";
import type { TurnPlans } from "@/lib/plans/turns";
import { readJournal, readModelCalls, readOfferedModels, readVitals, readWorkerEnd } from "./worker-reports";
import type { DevServers } from "@/lib/servers";
import { beginSetup } from "@/lib/setups";
import { secretPaths } from "@/lib/secrets";
import { saveModelCalls } from "@/lib/threads/model-calls";
import { saveParts } from "@/lib/threads/parts";
import { withFiles } from "@/lib/threads/prompt";
import type { QueuedThread, RunningThread, ThreadQueue } from "@/lib/threads/queue";
import type { SentMessage } from "@/lib/threads/types";
import { DEFAULT_WORKFLOW, readWorkflow, WORKFLOW_FILE } from "@/lib/workflow/declaration";
import { ENVIRONMENT_FILE, NO_ENVIRONMENT, readEnvironment } from "@/lib/workflow/environment";
import { WorkflowError } from "@/lib/workflow/read";
import type {
  BootGrant,
  Delivery,
  DeliveryConflict,
  DeliveryDelayed,
  Failure,
  FailureCode,
  FinishReply,
  FinishReport,
  HeartbeatReply,
  NextReply,
  Progress,
  SavedArtifacts,
  SetupReports,
  TurnGrant,
  TurnMessage,
} from "@anvil/protocol";
import type { AccountSecretAccess, ThreadStorageAccess, TurnSecretAccess } from "./aws";
import { accountsUrl } from "@/lib/mcp/links";
import { ticketOffice, type Ticket, type TicketKind } from "./tickets";

const MINUTE = 60_000;
const BOOT_WINDOW = 10 * MINUTE;
// Every answer renews it, so this is how long anvil can be away before a worker cannot come back.
const WORKER_TOKEN_LIFE = 12 * 60 * MINUTE;
// It also ends with its turn.
const TEST_SESSION_LIFE = 3 * 60 * MINUTE;
const RATE_LIMIT_PAUSE = 15 * MINUTE;

type RouterOptions = {
  ticketKey: string;
  url: string;
  release: Boot["release"];
  queue: ThreadQueue;
  machines: MachinesControl;
  accounts: AccountSecretAccess;
  secrets: TurnSecretAccess;
  storage: ThreadStorageAccess;
  artifacts: ArtifactStore;
  environments: EnvironmentStore;
  repositories: RepositoryAccess | null;
  plans: TurnPlans;
  servers: Pick<DevServers, "readerOf">;
  // Goes on after the answer, so that nobody waits for it.
  later: (work: () => Promise<void>) => void;
};

const WORKER_FAILURES = new Set<FailureCode>(["agent_error", "step_failed", "rate_limited", "session_failed"]);

// What became of the commits: delivered or not, back to the worker with a conflict, given up because of one, or not
// delivered yet and why.
type Delivered = {
  delivery?: Record<string, unknown>;
  conflict?: DeliveryConflict;
  undelivered?: NonNullable<Failure["delivery"]>;
  delayed?: string;
};

const after = (ms: number) => new Date(Date.now() + ms);

// A worker from before the choice knows opus and sonnet, in medium.
const knowsChoices = (value: unknown) => isRecord(value) && value.choices === true;
const isEarlier = ({ model, effort }: Pick<ModelChoice, "model" | "effort">) => (model === "opus" || model === "sonnet") && effort === defaultChoice.effort;

const unauthorized = () => answer({ code: "unauthorized" }, 401);

function readDelivery(value: unknown): Delivery | undefined {
  if (!isRecord(value)) return undefined;
  const { commit, error, unresolved } = value;
  if (typeof commit === "string") {
    if (unresolved === null) return { commit, unresolved };
    return typeof unresolved === "string" ? { commit, unresolved: unresolved.slice(0, 1000) } : { commit };
  }
  return typeof error === "string" ? { error: error.slice(0, 2000) } : undefined;
}

function readArtifacts(value: unknown): SavedArtifacts | undefined {
  if (!isRecord(value) || typeof value.saved !== "number" || !Array.isArray(value.problems)) return undefined;
  return { saved: value.saved, problems: value.problems.map((problem) => String(problem).slice(0, 500)) };
}

const readBody = (request: Request): Promise<unknown> => request.json().catch(() => null);

function readProgress(value: unknown): Progress | null {
  if (!isRecord(value) || !Number.isSafeInteger(value.from) || Number(value.from) < 0) return null;
  return Array.isArray(value.parts) && value.parts.every(isRecord) ? (value as Progress) : null;
}

function readReport(value: unknown): FinishReport | null {
  if (!isRecord(value)) return null;
  const report = value as Partial<{
    outcome: string;
    response: unknown;
    outputs: unknown;
    delivery: unknown;
    artifacts: unknown;
    plan: unknown;
    failure: Partial<Failure>;
  }>;
  if (report.outcome === "done") {
    return typeof report.response === "string" && report.response.trim()
      ? {
          outcome: "done",
          response: report.response,
          outputs: isRecord(report.outputs) ? report.outputs : undefined,
          delivery: readDelivery(report.delivery),
          artifacts: readArtifacts(report.artifacts),
        }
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
  url,
  release,
  queue,
  machines,
  accounts,
  secrets,
  storage,
  artifacts,
  environments,
  repositories,
  plans,
  servers,
  later,
}: RouterOptions) {
  const tickets = ticketOffice(ticketKey);

  const ticketFrom = (request: Request, kind: TicketKind) => tickets.read(kind, bearer(request.headers));

  const bootWith = (kind: "boot" | "save", ticket: Ticket): Boot => ({
    url,
    code: tickets.issue(kind, ticket, after(BOOT_WINDOW)),
    release,
  });

  const saveBoot = (threadId: string, stateVersion: number) => bootWith("save", { threadId, stateVersion });

  const workerToken = ({ threadId, stateVersion }: Ticket) =>
    tickets.issue("worker", { threadId, stateVersion }, after(WORKER_TOKEN_LIFE));

  // What the files of the project say, read once. A step of a flow brings its own workflow.
  async function declaredBy({ id, access, workflow, environment }: QueuedThread) {
    if (workflow && environment) return { workflow, environment };
    const read = (paths: string[]) => repositories!.readFiles(id, paths);
    const [workflowFile, environmentFile] =
      access === "none" ? [] : (await read([WORKFLOW_FILE, ENVIRONMENT_FILE])).files;
    const declared = workflow ?? (workflowFile ? readWorkflow(workflowFile.toString()) : DEFAULT_WORKFLOW);
    const found = environment
      ? { environment, template: null }
      : environmentFile
        ? await readEnvironment(environmentFile, read)
        : { environment: NO_ENVIRONMENT, template: null };
    if (found.environment.template && found.template) await environments.keep(found.environment.template.key, found.template);
    if (!environment) await queue.adoptEnvironment(id, found.environment);
    if (!workflow) await queue.adopt(id, declared);
    return { workflow: declared, environment: found.environment };
  }

  // Until the machine speaks for itself, only EC2 knows how far it is.
  async function followStart(threadId: string, machineId: string, setup: SetupReports) {
    const standing = await machines.watch(threadId, machineId);
    if (standing?.state === "running") {
      setup.end("start");
      const { host_check: host, system_check: system } = standing;
      setup.begin("boot", host && system ? `When EC2 said that it runs, its status checks were ${host} (host) and ${system} (system)` : undefined);
    } else if (standing?.state && standing.state !== "pending") {
      setup.fail(standing.reason ?? `EC2 says that the machine is ${standing.state}`);
    }
    await setup.sent();
  }

  async function launch(thread: QueuedThread) {
    const { id, stateVersion } = thread;
    if (thread.access !== "none" && !repositories) {
      await queue.fail(id, stateVersion, {
        code: "access_unavailable",
        message: "Repository access is not available yet",
      });
      return;
    }
    const { key, reports: setup } = beginSetup({ thread: id }, stateVersion);
    setup.begin("request");
    try {
      const { workflow, environment } = await declaredBy(thread);
      setup.runsOn(workflow.runsOn);
      const { outcome, machine } = await machines.start(id, {
        runsOn: workflow.runsOn,
        boot: { ...bootWith("boot", { threadId: id, stateVersion }), setup: key },
        rehearsedError: thread.rehearsedAwsError,
        template: environment.template && (await environments.wanted(environment.template)),
        ownerId: thread.ownerId,
      });
      if (outcome === "wait") {
        setup.begin("request", "The machine is still going off or on, and is asked again within about a minute");
        await queue.postpone(id, stateVersion, after(MINUTE), null);
      } else if (outcome === "running") {
        // Its worker takes the turn without a start.
        setup.end("request");
        for (const step of setupSteps.ec2) setup.skip(step, "The machine was already on");
        setup.finish();
      } else {
        setup.end("request");
        setup.begin("start");
        if (machine) later(() => followStart(id, machine.id, setup));
      }
    } catch (error) {
      const why = error instanceof WorkflowError || error instanceof NoRoom || error instanceof MachineRefused || error instanceof RepositoryError;
      setup.fail(why ? error.message : "anvil could not reach AWS");
      if (error instanceof WorkflowError) {
        await queue.fail(id, stateVersion, { code: "workflow_invalid", message: error.message.slice(0, 2000) });
        return;
      }
      if (error instanceof NoRoom) {
        await queue.postpone(id, stateVersion, after(MINUTE), null, error.message);
        return;
      }
      console.error("A machine could not be started", error instanceof Error ? error.message : "unknown");
      await queue.postpone(id, stateVersion, after(MINUTE), why ? error.message : "anvil could not reach AWS");
    } finally {
      later(setup.sent);
    }
  }

  async function dispatch() {
    const launches: Promise<void>[] = [];
    for (;;) {
      const thread = await queue.claim(after(BOOT_WINDOW));
      if (!thread) break;
      launches.push(launch(thread));
    }
    const failed = (await Promise.allSettled(launches)).filter(({ status }) => status === "rejected");
    if (failed.length) throw new Error(`${failed.length} threads could not be dispatched`);
  }

  const files = { bucket: storage.bucket, region: storage.region };

  async function repositoryFor(thread: RunningThread, ticket: string) {
    if (thread.access === "none") return null;
    if (!repositories) throw new RepositoryError("access_not_allowed", "Repository access is not available yet");
    return repositories.grant(thread.id, ticket);
  }

  async function deliver(threadId: string, stateVersion: number, delivery: Delivery | undefined): Promise<Delivered> {
    if (!delivery || !(await queue.heartbeat(threadId, stateVersion)).working) return {};
    if ("error" in delivery) return { delivery: { status: "failed", message: delivery.error } };
    try {
      if (!repositories) throw new RepositoryError("access_not_allowed", "Repository access is not available yet");
      const solvable = delivery.unresolved === null;
      const result = await repositories.deliver(threadId, delivery.commit, !solvable);
      if (result.status === "kept") return { delivery: result };
      if (result.code === "rebase_conflict") {
        const { branch, commit, files = [], message } = result;
        if (solvable) return { conflict: { branch, repository: await repositories.grant(threadId, workerToken({ threadId, stateVersion })) } };
        return { undelivered: { status: "conflict", commit, branch, files, message } };
      }
      const { pullRequestUrl, ...published } = result;
      return { delivery: { ...published, pull_request_url: pullRequestUrl } };
    } catch (error) {
      const known = error instanceof RepositoryError;
      const delayed = passingReason(error);
      if (!known || delayed) console.error(delayed ? "Delivery delayed" : "Delivery failed", threadId, error instanceof Error ? error.message : "unknown");
      if (delayed) return { delayed };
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

  // Null for every thread but the last step of a plan for anvil.
  async function testSession(thread: RunningThread) {
    if (!(await checksAnvil(thread))) return null;
    return { [TEST_SESSION]: tickets.issue("test-session", { threadId: thread.id, stateVersion: thread.stateVersion }, after(TEST_SESSION_LIFE)) };
  }

  async function opensTestSession(token: string) {
    const ticket = tickets.read("test-session", token);
    const current = ticket && (await queue.current(ticket.threadId));
    return current?.state === "running" && current.stateVersion === ticket?.stateVersion;
  }

  const fileLinks = (files: SentMessage["attachments"]) =>
    Promise.all(files.map(async (item) => ({ id: item.id, name: item.name, url: await artifacts.attachmentUrl(item) })));

  const messagesFor = (sent: SentMessage[], anyChoice = true): Promise<TurnMessage[]> =>
    Promise.all(
      sent.map(async ({ id, message, attachments, offered_at, delivered_at, removing_at, ...stored }) => {
        const choice = readChoice(stored);
        const told = choice && (anyChoice || isEarlier(choice)) ? choice : { model: null };
        return {
          id,
          text: withFiles(message, attachments),
          ...told,
          agentModel: stored.agent_model,
          attachments: await fileLinks(attachments),
          offered: offered_at !== null,
          removing: removing_at !== null && delivered_at === null,
        };
      }),
    );

  // What the worker gets in on, and with that which agent does the work.
  async function accountFor({ id, agent, agentModel, account }: RunningThread): Promise<Pick<TurnGrant, "claude" | "opencode">> {
    if (agent === "opencode") return { claude: null, opencode: { key: account && (await accounts.grant(id, account.secret_arn)), model: agentModel } };
    if (!account) throw new Error("The turn has no Claude account");
    return { claude: await accounts.grant(id, account.secret_arn) };
  }

  // Ends the turn for a reason that would only come again. Anything that passes reaches the worker as an outage instead:
  // it asks again, and gets the same turn as long as it has not begun it.
  async function refuseTurn(thread: RunningThread, error: unknown, failure: Failure) {
    console.error("A turn could not be granted", thread.id, error instanceof Error ? error.message : "unknown");
    if (passingReason(error)) throw error;
    await queue.fail(thread.id, thread.stateVersion, failure);
    return null;
  }

  async function grantTurn(thread: RunningThread): Promise<TurnGrant | null> {
    const ticket = workerToken({ threadId: thread.id, stateVersion: thread.stateVersion });
    let repository: TurnGrant["repository"];
    try {
      repository = await repositoryFor(thread, ticket);
    } catch (error) {
      return refuseTurn(thread, error, {
        code: "access_unavailable",
        message: error instanceof RepositoryError ? error.message : "The repository could not be reached",
      });
    }
    try {
      const { setup, desktop, artifacts: paths } = thread.workflow;
      const { template, services, install, secrets: secretNames, dev } = thread.environment ?? NO_ENVIRONMENT;
      return {
        purpose: "turn",
        threadId: thread.id,
        turnId: thread.turnId,
        steps: thread.steps,
        setup: [...new Set([...setup, ...services])],
        environment: {
          template: template && { key: template.key, url: await environments.url(template.key) },
          install,
          secrets: secretNames,
          dev,
        },
        desktop,
        artifacts: paths,
        attachments: await fileLinks(thread.attachments),
        messages: await messagesFor(thread.messages),
        ...thread.choice,
        plan: thread.steps.some((step) => "approval" in step) ? { schema: plans.schema() } : null,
        repository,
        ownerId: thread.ownerId,
        workerToken: ticket,
        storage: files,
        ...(await accountFor(thread)),
        secrets: await secrets(thread.id, await secretPaths(thread.ownerId, thread.projectId)),
        variables: await testSession(thread),
      };
    } catch (error) {
      return refuseTurn(thread, error, {
        code: "boot_failed",
        message: "The machine could not get access to the account of its agent, the secrets or the attached files",
      });
    }
  }

  async function bootToSave(request: Request) {
    const ticket = ticketFrom(request, "save");
    if (!ticket) return unauthorized();
    const codeHash = createHash("sha256").update(bearer(request.headers)).digest("hex");
    const saving = await queue.startSave(ticket.threadId, ticket.stateVersion, codeHash);
    if (!saving) return unauthorized();
    const grant: BootGrant = {
      purpose: "save",
      threadId: ticket.threadId,
      turnId: saving.turnId,
      workerToken: workerToken(ticket),
      storage: files,
      direct: await directAccess(ticket.threadId),
    };
    return answer(grant);
  }

  async function boot(request: Request) {
    const ticket = ticketFrom(request, "boot");
    if (!ticket) return bootToSave(request);
    const thread = await queue.start(ticket.threadId, ticket.stateVersion, "boot");
    if (!thread) return unauthorized();
    const grant = await grantTurn(thread);
    return grant ? answer({ ...grant, direct: await directAccess(thread.id) } satisfies BootGrant) : answer({ code: "internal" }, 409);
  }

  // Asked when the database says that there is something for the worker, and by the way to renew its token.
  async function next(request: Request) {
    const ticket = ticketFrom(request, "worker");
    if (!ticket) return unauthorized();
    const value = await readBody(request);
    const vitals = isRecord(value) ? readVitals(value.vitals) : undefined;
    const { where, desktop, controlled } = await queue.exchange(ticket.threadId, ticket.stateVersion, { vitals });
    if (!where) return unauthorized();
    // A turn that started while the worker did not hear the answer is still for it.
    const missed = where.state === "running" && where.stateVersion > ticket.stateVersion;
    const from = missed ? where.stateVersion - 1 : where.state === "queued" ? where.stateVersion : null;
    // It leaves such a turn to the worker that the machine starts with next.
    const beyond = from !== null && !missed && !knowsChoices(value) && !isEarlier((await queue.current(ticket.threadId))?.choice ?? defaultChoice);
    const thread = from === null || beyond ? null : await queue.start(ticket.threadId, from, "waiting");
    // An earlier worker cannot ask the database and would ask here again at once. Its work is saved, so it leaves.
    const waits = isRecord(value) && value.direct === true;
    const reply: NextReply = {
      turn: thread ? await grantTurn(thread) : null,
      leave: where.state === "canceled" || beyond || (!waits && !thread),
      desktop,
      controlled,
      workerToken: workerToken(ticket),
    };
    return answer(reply);
  }

  // What git and gh of the machine read from GitHub.
  async function proxy(request: Request) {
    if (!repositories) return answer({ message: "Repository access is not available yet" }, 503);
    const token = password(request.headers);
    return repositories.proxy(request, tickets.read("worker", token), servers.readerOf(token));
  }

  async function threadStorage(request: Request) {
    const ticket = ticketFrom(request, "worker");
    if (!ticket) return unauthorized();
    return answer(await storage.issue(ticket.threadId));
  }

  async function heartbeat(request: Request) {
    const ticket = ticketFrom(request, "worker");
    if (!ticket) return unauthorized();
    const value = await readBody(request);
    const step = isRecord(value) && Number.isInteger(value.step) ? Number(value.step) : undefined;
    const vitals = isRecord(value) ? readVitals(value.vitals) : undefined;
    const delivered = isRecord(value) && Array.isArray(value.delivered) ? value.delivered.map(String) : [];
    const removed = isRecord(value) && Array.isArray(value.removed) ? value.removed.map(String) : [];
    const told = isRecord(value) ? readModelCalls(value.modelCalls) : undefined;
    const [{ working, messages, desktop, controlled, crash }] = await Promise.all([
      queue.exchange(ticket.threadId, ticket.stateVersion, { step, vitals, delivered, removed }),
      told && saveModelCalls(ticket.threadId, ticket.stateVersion, told),
    ]);
    const reply: HeartbeatReply = {
      continue: working,
      desktop,
      controlled,
      crash,
      messages: await messagesFor(messages, knowsChoices(value)),
      workerToken: workerToken(ticket),
    };
    return answer(reply);
  }

  async function artifact(request: Request) {
    const ticket = ticketFrom(request, "worker");
    if (!ticket) return unauthorized();
    const value = await readBody(request);
    const stored = await artifacts.record(ticket.threadId, value);
    return stored ? answer({ ok: true }) : answer({ code: "invalid_input" }, 400);
  }

  async function journal(request: Request) {
    const ticket = ticketFrom(request, "worker");
    if (!ticket) return unauthorized();
    const found = readJournal(await readBody(request));
    if (!found) return answer({ code: "invalid_input" }, 400);
    await queue.recordJournal(ticket.threadId, found);
    return answer({ ok: true });
  }

  // The models that the agent of the thread offers, for who chooses one later.
  async function models(request: Request) {
    const ticket = ticketFrom(request, "worker");
    if (!ticket) return unauthorized();
    const found = readOfferedModels(await readBody(request));
    if (!found) return answer({ code: "invalid_input" }, 400);
    await queue.offers(ticket.threadId, ticket.stateVersion, found.models);
    return answer({ ok: true });
  }

  async function leave(request: Request) {
    const ticket = tickets.readAny(bearer(request.headers));
    if (!ticket) return unauthorized();
    const value = await readBody(request);
    const said = isRecord(value) && typeof value.message === "string" ? value.message.slice(0, 1000) : null;
    const { threadId, stateVersion } = ticket;
    if (isRecord(value) && value.saving === true) await queue.recordSave(threadId, said);
    const lost = isRecord(value) && value.lost === true;
    // A machine that started again by itself only has the boot code of its first turn, and names the turn it lost.
    const turn = lost && Number.isSafeInteger(value.turn) ? Math.max(stateVersion, Number(value.turn)) : stateVersion;
    const current = await queue.current(threadId);
    const working = current?.state === "running" && current.stateVersion === turn;
    if (working) {
      await queue.fail(threadId, turn, {
        code: lost ? "machine_lost" : "agent_error",
        message: said ?? "The machine left before the work ended",
        ...(lost ? { workerEnd: readWorkerEnd(value.workerEnd) } : {}),
      });
    }
    await machines.stop(threadId, working && lost);
    if (current?.state === "queued" && current.stateVersion === stateVersion) {
      const reason = said ?? "The machine left before the work started";
      await queue.postpone(threadId, current.stateVersion, after(MINUTE), reason);
    }
    return answer({ ok: true });
  }

  async function plan(request: Request) {
    const ticket = ticketFrom(request, "worker");
    if (!ticket) return unauthorized();
    if (!(await queue.heartbeat(ticket.threadId, ticket.stateVersion)).working) return unauthorized();
    const value = await readBody(request);
    if (!isRecord(value)) return answer({ code: "invalid_input" }, 400);
    return answer({ errors: plans.check(ticket.threadId, value) });
  }

  async function progress(request: Request) {
    const ticket = ticketFrom(request, "worker");
    if (!ticket) return unauthorized();
    const update = readProgress(await readBody(request));
    if (!update) return answer({ code: "invalid_input" }, 400);
    await saveParts(ticket.threadId, ticket.stateVersion, update);
    return answer({ ok: true });
  }

  // Only what is about the account of the turn is told to it, and the thread then says which one it is.
  async function failureOf(threadId: string, stateVersion: number, failure: Failure): Promise<Failure> {
    const { code, message, resetsAt } = failure;
    const detail = message.replace(/\.$/, "");
    if (code !== "rate_limited" && code !== "session_failed") return failure;
    const [turn, current] = await Promise.all([queue.accountOf(threadId, stateVersion), queue.current(threadId)]);
    const agent = current?.agent ?? defaultAgent;
    const name = agentNames[agent];
    if (!turn) {
      // Only OpenCode works without an account.
      const why = code === "session_failed" ? "needs an account for this model" : "has no free use left now";
      return { code, detail, message: `${name} ${why}: ${detail}. Add an account at ${accountsUrl(agent)}, or continue this thread with another model: agent_model in reply.` };
    }
    const account = turn.name;
    const other = `${agent}_account in reply`;
    if (code === "session_failed") {
      await queue.reportClaude(threadId, stateVersion, "session_failed", detail);
      const [refused, stored] = agent === "claude" ? ["session", "token"] : ["key", "key"];
      return {
        code, account, detail,
        message: `${name} refused the ${refused} of the ${name} account "${account}": ${detail}. The owner has to store a new ${stored} for it at ${accountsUrl(agent)}. Or continue this thread with another account: ${other}.`,
      };
    }
    const until = pauseEnd(resetsAt);
    await queue.reportClaude(threadId, stateVersion, "out_of_limit", detail, until);
    return {
      code, account, detail, resetsAt: until.toISOString(),
      message: `The ${name} account "${account}" is out of limit until ${until.toISOString().slice(0, 16).replace("T", " ")} UTC, and its threads wait until then. To go on now, continue this thread with another account: ${other}. ${name} said: ${detail}`,
    };
  }

  async function finish(request: Request) {
    const ticket = ticketFrom(request, "worker");
    if (!ticket) return unauthorized();
    const value = await readBody(request);
    const report = readReport(value);
    if (!report) return answer({ code: "invalid_input" }, 400);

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
        const { delivery, conflict, undelivered, delayed } = await deliver(threadId, stateVersion, report.delivery);
        // The turn stays open, and the worker reports it again until the commits are delivered.
        if (delayed) return answer({ code: "delivery_delayed", message: delayed } satisfies DeliveryDelayed, 503);
        if (conflict) return answer({ conflict } satisfies FinishReply);
        if (undelivered) {
          const why = report.delivery && "commit" in report.delivery ? report.delivery.unresolved : null;
          await queue.fail(threadId, stateVersion, {
            code: "delivery_conflict",
            message: [
              `Not delivered: conflict${undelivered.files.length ? ` in ${undelivered.files.join(", ")}` : ""}.`,
              `The commits are on ${undelivered.branch} instead.`,
              why,
            ].filter(Boolean).join(" "),
            delivery: undelivered,
          });
        } else {
          await queue.finish(threadId, stateVersion, report.response, {
            ...report.outputs,
            ...(delivery ? { delivery } : {}),
            ...(report.artifacts ? { artifacts: report.artifacts } : {}),
          });
        }
      }
    } else {
      await queue.fail(threadId, stateVersion, await failureOf(threadId, stateVersion, report.failure));
    }
    if (report.outcome !== "failed") await queue.reportClaude(threadId, stateVersion, "connected");
    return answer({ ok: true });
  }

  return {
    dispatch,
    saveBoot,
    boot,
    next,
    proxy,
    opensTestSession,
    storage: threadStorage,
    heartbeat,
    artifact,
    plan,
    progress,
    finish,
    leave,
    journal,
    models,
  };
}
