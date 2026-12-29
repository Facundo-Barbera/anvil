import { createHash, randomUUID } from "node:crypto";
import {
  ThreadError,
  type Approval,
  type Artifact,
  type Bot,
  type Delegations,
  type NewThread,
  type Plan,
  type PlanComment,
  type PlanDraft,
  type Thread,
  type ThreadCore,
} from "@/lib/contracts/pr4";
import { reviewUrl } from "@/lib/mcp/links";

const PROJECTS = new Set(["demo"]);
const OPEN_LIMIT = 20;
const PLAN_LIMIT = 5;
const PAGE_SIZE = 20;
const LINK_SECONDS = 300;

export type Turn =
  | { kind: "prompt"; text: string }
  | { kind: "reply"; text: string }
  | { kind: "changes"; comments: PlanComment[] }
  | { kind: "approved"; note: string | null };

export type StoredArtifact = Pick<Artifact, "name" | "type"> & { body: string };

export type Outcome =
  | { kind: "ask"; question: string }
  | { kind: "propose"; plan: PlanDraft }
  | { kind: "finish"; response: string; outputs?: Record<string, unknown>; artifacts?: StoredArtifact[] }
  | { kind: "fail"; reason: string };

export interface Run {
  threadId: string;
  stateVersion: number;
  thread: Thread;
  turns: Turn[];
}

interface Entry {
  botId: string;
  requestHash: string;
  idempotencyKey: string | null;
  thread: Thread;
  turns: Turn[];
  plans: Plan[];
  artifacts: StoredArtifact[];
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const isOpen = ({ state }: Thread) => state === "queued" || state === "running" || state === "waiting";

export class FakeCore implements ThreadCore {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly delegations: Delegations) {}

  async create(bot: Bot, input: NewThread) {
    const { idempotencyKey, ...request } = input;
    const requestHash = sha256(JSON.stringify(request));
    const owned = [...this.entries.values()].filter((entry) => entry.botId === bot.id);

    const earlier = idempotencyKey && owned.find((entry) => entry.idempotencyKey === idempotencyKey);
    if (earlier) {
      if (earlier.requestHash === requestHash) return structuredClone(earlier.thread);
      throw new ThreadError("idempotency_conflict", "This idempotency_key was used with other inputs.", {
        currentState: earlier.thread.state,
      });
    }

    if (input.project && !PROJECTS.has(input.project)) {
      throw new ThreadError("project_not_found", `There is no project named ${input.project}.`);
    }
    if (input.access !== "none" && !input.project) {
      throw new ThreadError("access_not_allowed", "Repository access needs a project.");
    }
    if (owned.filter(({ thread }) => isOpen(thread)).length >= OPEN_LIMIT) {
      throw new ThreadError("limit_reached", `You already have ${OPEN_LIMIT} open threads.`, { retryable: true });
    }

    const thread: Thread = {
      id: `thr_${randomUUID()}`,
      title: input.title ?? input.prompt.split("\n")[0].slice(0, 80),
      prompt: input.prompt,
      profile: input.profile,
      project: input.project ?? null,
      access: input.access,
      askFirst: input.askFirst,
      model: input.model ?? "sonnet",
      state: "queued",
      stateVersion: 1,
      waitingFor: null,
      response: null,
      outputs: {},
      machine: null,
      failure: null,
    };
    this.entries.set(thread.id, {
      botId: bot.id,
      requestHash,
      idempotencyKey: idempotencyKey ?? null,
      thread,
      turns: [{ kind: "prompt", text: input.prompt }],
      plans: [],
      artifacts: [],
    });
    return structuredClone(thread);
  }

  async get(bot: Bot, threadId: string) {
    return structuredClone(this.owned(bot, threadId).thread);
  }

  async listOpen(bot: Bot) {
    return [...this.entries.values()]
      .filter((entry) => entry.botId === bot.id && isOpen(entry.thread))
      .map((entry) => structuredClone(entry.thread));
  }

  async plan(bot: Bot, threadId: string, version?: number) {
    const { plans, thread } = this.owned(bot, threadId);
    if (!plans.length) {
      throw new ThreadError("no_plan", "This thread has no proposal.", { currentState: thread.state });
    }
    const plan = version === undefined ? plans.at(-1) : plans[version - 1];
    if (!plan) {
      throw new ThreadError("version_not_found", `There is no plan version ${version}.`, {
        currentState: thread.state,
      });
    }
    return { ...plan };
  }

  async approve(
    bot: Bot,
    threadId: string,
    decision: { version: number; sha256: string; note?: string },
  ): Promise<Approval> {
    const { entry, delegation } = await this.decide(bot, threadId, decision.version, decision.sha256);
    entry.turns.push({ kind: "approved", note: decision.note ?? null });
    this.move(entry, { state: "queued", waitingFor: null });
    return {
      thread: structuredClone(entry.thread),
      approvedBy: bot.name,
      onBehalfOf: delegation.onBehalfOf,
      delegationId: delegation.id,
    };
  }

  async requestChanges(bot: Bot, threadId: string, decision: { version: number; comments: PlanComment[] }) {
    const { entry } = await this.decide(bot, threadId, decision.version);
    if (entry.plans.length >= PLAN_LIMIT) {
      throw new ThreadError("revision_limit", `A proposal can have ${PLAN_LIMIT} versions at most.`, {
        currentState: entry.thread.state,
      });
    }
    entry.turns.push({ kind: "changes", comments: decision.comments });
    this.move(entry, { state: "queued", waitingFor: null });
    return structuredClone(entry.thread);
  }

  async reply(bot: Bot, threadId: string, message: string) {
    const entry = this.owned(bot, threadId);
    const { state, waitingFor } = entry.thread;
    if (waitingFor === "approval") {
      throw new ThreadError("approval_pending", "This thread waits for approve or request_changes.", {
        currentState: state,
      });
    }
    if (state !== "waiting" && state !== "done" && state !== "failed") {
      throw new ThreadError("invalid_state", `A ${state} thread cannot take a reply.`, {
        currentState: state,
        retryable: state !== "canceled",
      });
    }
    entry.turns.push({ kind: "reply", text: message });
    this.move(entry, { state: "queued", waitingFor: null, failure: null });
    return structuredClone(entry.thread);
  }

  async artifacts(bot: Bot, threadId: string, filter: { type?: string; cursor?: string }) {
    const matching = this.owned(bot, threadId).artifacts.filter(
      ({ type }) => !filter.type || type === filter.type,
    );
    const start = filter.cursor === undefined ? 0 : Number(filter.cursor);
    if (!Number.isInteger(start) || start < 0) {
      throw new ThreadError("invalid_input", "This cursor is not valid.");
    }
    const end = start + PAGE_SIZE;
    const expiresAt = new Date(Date.now() + LINK_SECONDS * 1000).toISOString();
    return {
      items: matching.slice(start, end).map(({ name, type, body }) => ({
        name,
        type,
        size: Buffer.byteLength(body),
        sha256: sha256(body),
        url: `data:${type};base64,${Buffer.from(body).toString("base64")}`,
        expiresAt,
      })),
      nextCursor: end < matching.length ? String(end) : null,
    };
  }

  async cancel(bot: Bot, threadId: string) {
    const entry = this.owned(bot, threadId);
    const { state } = entry.thread;
    if (state === "done" || state === "failed") {
      throw new ThreadError("invalid_state", `This thread is already ${state}.`, { currentState: state });
    }
    if (state !== "canceled") this.move(entry, { state: "canceled", waitingFor: null, machine: null });
    return structuredClone(entry.thread);
  }

  claim(threadId: string): Run | null {
    const entry = this.entries.get(threadId);
    if (entry?.thread.state !== "queued") return null;
    this.move(entry, { state: "running", machine: `fake-${entry.thread.profile}` });
    return {
      threadId,
      stateVersion: entry.thread.stateVersion,
      thread: structuredClone(entry.thread),
      turns: structuredClone(entry.turns),
    };
  }

  report(run: Run, outcome: Outcome) {
    const entry = this.entries.get(run.threadId);
    if (entry?.thread.stateVersion !== run.stateVersion) return;

    switch (outcome.kind) {
      case "ask":
        this.move(entry, { state: "waiting", waitingFor: "reply", response: outcome.question });
        return;
      case "propose":
        entry.plans.push({
          ...outcome.plan,
          version: entry.plans.length + 1,
          sha256: sha256(outcome.plan.html),
        });
        this.move(entry, { state: "waiting", waitingFor: "approval", response: outcome.plan.summary });
        return;
      case "finish":
        entry.artifacts.push(...(outcome.artifacts ?? []));
        this.move(entry, {
          state: "done",
          response: outcome.response,
          outputs: outcome.outputs ?? {},
          machine: null,
        });
        return;
      case "fail":
        this.move(entry, { state: "failed", failure: outcome.reason, machine: null });
    }
  }

  private owned(bot: Bot, threadId: string) {
    const entry = this.entries.get(threadId);
    if (entry?.botId !== bot.id) throw new ThreadError("not_found", "There is no such thread.");
    return entry;
  }

  private async decide(bot: Bot, threadId: string, version: number, hash?: string) {
    const delegation = await this.delegations.find(bot.id, this.owned(bot, threadId).thread.project);
    const entry = this.owned(bot, threadId);
    const { state, waitingFor } = entry.thread;
    if (waitingFor !== "approval") {
      throw new ThreadError("invalid_state", "This thread does not wait for approval.", { currentState: state });
    }
    const latest = entry.plans[entry.plans.length - 1];
    if (latest.version !== version || (hash !== undefined && latest.sha256 !== hash)) {
      throw new ThreadError("stale_plan", "This is not the current proposal. Read it again with plan.", {
        currentState: state,
      });
    }
    if (!delegation) {
      throw new ThreadError("not_delegated", "Only the owner can decide on this proposal. Send them review_url.", {
        currentState: state,
        reviewUrl: reviewUrl(threadId, latest.version),
      });
    }
    return { entry, delegation };
  }

  private move(entry: Entry, change: Partial<Thread>) {
    entry.thread = { ...entry.thread, ...change, stateVersion: entry.thread.stateVersion + 1 };
  }
}
