import { execFileSync } from "node:child_process";
import { chown, mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import type { ThreadSession } from "../contracts/pr9.js";
import { runAgent } from "./agent.js";
import { anvilClient, Refused } from "./anvil.js";
import { readClaudeToken } from "./claude-token.js";
import {
  assertNothingOutranks,
  assertProcessIsolation,
  removeOutranking,
  type AgentUser,
} from "./environment.js";
import { assertManagedSettings, installManagedSettings } from "./managed-settings.js";
import { planTool } from "./plan.js";
import type { Delivery, FinishReport, TurnGrant } from "@anvil/protocol";
import { redactor } from "./redact.js";
import { openSession } from "./session.js";
import { toolsFor } from "./tools.js";

const BOOT_FILE = "/run/anvil/boot.json";
const AGENT = "anvil-agent";
const HEARTBEAT = 30_000;
const NEXT_TURN_POLL = 10_000;
const LONGEST_IDLE = 20 * 60_000;

const describe = (error: unknown) => (error instanceof Error ? error.message : "Unknown error");

async function agentUser(): Promise<AgentUser> {
  const id = (flag: string) => Number(execFileSync("id", [flag, AGENT], { encoding: "utf8" }));
  const home = `/home/${AGENT}`;
  const user = { uid: id("-u"), gid: id("-g"), home, workspace: path.join(home, "workspace") };
  if (user.uid === 0) throw new Error("The agent cannot run as root");
  await mkdir(user.workspace, { recursive: true });
  await chown(user.workspace, user.uid, user.gid);
  return user;
}

async function takeBootFile() {
  const { url, code } = JSON.parse(await readFile(BOOT_FILE, "utf8")) as { url: string; code: string };
  await rm(BOOT_FILE);
  return { url, code };
}

async function prepare(user: AgentUser) {
  await removeOutranking(user);
  await installManagedSettings();
  await assertNothingOutranks(user);
  await assertManagedSettings();
  await assertProcessIsolation(user);
}

type Turn = {
  user: AgentUser;
  grant: TurnGrant;
  anvil: ReturnType<typeof anvilClient>;
  open: (repository: TurnGrant["repository"]) => Promise<ThreadSession>;
};

function cleaned(report: FinishReport, clean: (text: string) => string): FinishReport {
  switch (report.outcome) {
    case "done":
      return { ...report, response: clean(report.response) };
    case "planned":
      return report;
    case "failed":
      return { outcome: "failed", failure: { ...report.failure, message: clean(report.failure.message) } };
  }
}

async function runTurn({ user, grant, anvil, open }: Turn) {
  const abort = new AbortController();
  let expired = false;
  let canceled = false;

  const limit = setTimeout(() => {
    expired = true;
    abort.abort();
  }, grant.limitMs);

  const beat = setInterval(async () => {
    const alive = await anvil.heartbeat(grant.workerToken).then(
      (reply) => reply.continue,
      (error) => !(error instanceof Refused),
    );
    if (alive) return;
    canceled = true;
    abort.abort();
  }, HEARTBEAT);

  let clean = redactor([]);
  let session: ThreadSession | null = null;
  let report: FinishReport;
  let proposal: Record<string, unknown> | null = null;
  try {
    await prepare(user);
    session = await open(grant.repository);
    const claudeToken = await readClaudeToken(grant.claude);
    clean = redactor([claudeToken, grant.workerToken, ...(grant.repository ? [grant.repository.token] : [])]);
    report = await runAgent({
      user,
      claudeToken,
      prompt: grant.prompt,
      model: grant.model,
      abort,
      session,
      tools: [
        ...toolsFor(grant.profile, { agent: user, signal: abort.signal, redact: clean }),
        ...(grant.plan
          ? [
              planTool({
                schema: grant.plan.schema,
                redact: clean,
                check: (plan) => anvil.checkPlan(grant.workerToken, plan),
                accept: (plan) => {
                  proposal = plan;
                },
              }),
            ]
          : []),
      ],
      planning: Boolean(grant.plan),
    });
    if (grant.plan && report.outcome === "done") {
      report = proposal
        ? { outcome: "planned", plan: proposal }
        : {
            outcome: "failed",
            failure: { code: "agent_error", message: `The agent ended without a proposal: ${report.response}` },
          };
    }
  } catch (error) {
    report = {
      outcome: "failed",
      failure: expired
        ? { code: "time_limit", message: "The thread reached its time limit" }
        : { code: "agent_error", message: describe(error) },
    };
  } finally {
    clearTimeout(limit);
  }

  if (session && report.outcome === "done" && grant.repository?.access === "write") {
    const delivery = await session.saveCommits().then(
      (commit): Delivery | null => commit === null ? null : { commit },
      (error): Delivery => ({ error: clean(describe(error)) }),
    );
    if (delivery) report = { ...report, delivery };
  }
  await session
    ?.save(grant.turnId)
    .catch((error) => console.error(`The session was not saved: ${clean(describe(error))}`));
  clearInterval(beat);
  if (canceled) return false;

  await anvil.finish(grant.workerToken, cleaned(report, clean));
  return true;
}

async function nextTurn(workerToken: string, anvil: ReturnType<typeof anvilClient>) {
  const deadline = Date.now() + LONGEST_IDLE;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, NEXT_TURN_POLL));
    try {
      const { turn } = await anvil.next(workerToken);
      if (turn) return turn;
    } catch (error) {
      if (error instanceof Refused) return null;
    }
  }
  return null;
}

try {
  const user = await agentUser();
  const { url, code } = await takeBootFile();
  const anvil = anvilClient(url);
  await prepare(user).catch(async (error) => {
    const failure = { code: "boot_failed", message: describe(error) } as const;
    await anvil.finish(code, { outcome: "failed", failure }).catch(() => {});
    throw error;
  });

  const first = await anvil.boot(code);
  let workerToken = first.workerToken;
  let session: ThreadSession | null = null;
  const open = async (repository: TurnGrant["repository"]) => {
    session ??= await openSession({
      threadId: first.threadId,
      cwd: user.workspace,
      user: { uid: user.uid, gid: user.gid },
      storage: { ...first.storage, credentials: () => anvil.storage(workerToken) },
      repository,
    });
    return session;
  };

  if (first.purpose === "save") {
    await (await open(null)).save(first.turnId);
  } else {
    let grant: TurnGrant | null = first;
    while (grant) {
      workerToken = grant.workerToken;
      console.log(`Thread ${grant.threadId} started turn ${grant.turnId}`);
      const finished = await runTurn({ user, grant, anvil, open });
      console.log(`Thread ${grant.threadId} ended turn ${grant.turnId}`);
      grant = finished ? await nextTurn(workerToken, anvil) : null;
    }
  }
} catch (error) {
  console.error(redactor([])(describe(error)));
  process.exitCode = 1;
}
