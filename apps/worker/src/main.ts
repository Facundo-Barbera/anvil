import { execFile, execFileSync } from "node:child_process";
import { chown, mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { runAgent } from "./agent.js";
import { downloadAttachments } from "./attachments.js";
import { anvilClient, Refused } from "./anvil.js";
import { installIdentity } from "../repo/git.js";
import { readClaudeToken } from "./claude-token.js";
import { ownerControl, type OwnerControl } from "./control.js";
import { desktopOf } from "./desktop.js";
import {
  assertNothingOutranks,
  assertProcessIsolation,
  commandEnvironment,
  removeOutranking,
  type AgentUser,
} from "./environment.js";
import { assertManagedSettings, installManagedSettings } from "./managed-settings.js";
import { outputsTool } from "./outputs.js";
import { planTool } from "./plan.js";
import type { Delivery, FinishReport, TurnGrant } from "@anvil/protocol";
import { progress } from "./progress.js";
import { redactor } from "./redact.js";
import { openSession, type ThreadSession } from "./session.js";
import { runSteps } from "./steps.js";

const BOOT_FILE = "/run/anvil/boot.json";
const AGENT = "anvil-agent";
const DOCKER_SETUP = fileURLToPath(new URL("../setup/docker.sh", import.meta.url));
const HEARTBEAT = 30_000;
const DESKTOP_HEARTBEAT = 3_000;
const RETRY_PAUSE = 1_000;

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

type Anvil = ReturnType<typeof anvilClient>;

type Desktop = { show: ReturnType<typeof desktopOf>; control: OwnerControl };

function connect(anvil: Anvil, firstToken: string, { show, control }: Desktop) {
  let token = firstToken;
  let watchful = false;
  const renew = (next: string) => {
    token = next;
    anvil.keep(token);
  };
  renew(firstToken);
  const follow = ({ desktop, controlled, crash }: { desktop: boolean; controlled: boolean; crash?: boolean }) => {
    if (crash) process.kill(process.pid, "SIGKILL");
    watchful = desktop;
    control.change(controlled);
    void show(desktop);
  };
  return {
    control,
    token: () => token,
    pause: () => (watchful ? DESKTOP_HEARTBEAT : HEARTBEAT),
    async beat(step: number) {
      try {
        const reply = await anvil.heartbeat(token, step);
        renew(reply.workerToken);
        follow(reply);
        return reply.continue;
      } catch (error) {
        return !(error instanceof Refused);
      }
    },
    async nextTurn(): Promise<TurnGrant | null> {
      for (;;) {
        try {
          const reply = await anvil.next(token);
          renew(reply.turn?.workerToken ?? reply.workerToken);
          follow(reply);
          if (reply.turn || reply.leave) return reply.turn;
        } catch (error) {
          if (error instanceof Refused) throw error;
          await new Promise((resolve) => setTimeout(resolve, RETRY_PAUSE));
        }
      }
    },
  };
}

type Turn = {
  user: AgentUser;
  grant: TurnGrant;
  anvil: Anvil;
  link: ReturnType<typeof connect>;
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

async function runTurn({ user, grant, anvil, link, open }: Turn) {
  const abort = new AbortController();
  let step = grant.steps[0]?.index ?? 0;
  let canceled = false;
  let over = false;
  let nextBeat: NodeJS.Timeout | undefined;
  let beating = Promise.resolve();
  const sendBeat = async () => {
    if (!(await link.beat(step))) {
      canceled = true;
      abort.abort();
    }
    clearTimeout(nextBeat);
    if (!over) nextBeat = setTimeout(beat, link.pause());
  };
  const beat = () => (beating = sendBeat());
  beat();

  let clean = redactor([]);
  const shown = progress(
    (update) => anvil.progress(link.token(), update),
    (text) => clean(text),
  );
  let session: ThreadSession | null = null;
  let report: FinishReport;
  let outputs: Record<string, unknown> = {};
  try {
    await prepare(user);
    const opened = await open(grant.repository);
    session = opened;
    const claudeToken = await readClaudeToken(grant.claude);
    clean = redactor([claudeToken, grant.workerToken, ...(grant.repository ? [grant.repository.token] : [])]);
    await downloadAttachments(grant.attachments, abort.signal);
    if (grant.setup.includes("docker")) await promisify(execFile)("bash", [DOCKER_SETUP], { signal: abort.signal });

    report = await runSteps({
      steps: grant.steps,
      user,
      env: commandEnvironment(user, grant.desktop),
      signal: abort.signal,
      begin(index) {
        step = index;
        beat();
      },
      async askAgent(prompt, planning) {
        let proposal: Record<string, unknown> | null = null;
        const answer = await runAgent({
          user,
          claudeToken,
          desktop: grant.desktop,
          prompt,
          model: grant.model,
          signal: abort.signal,
          control: link.control,
          prepare: () => prepare(user),
          session: opened,
          planning,
          observe: shown.observe,
          tools: [
            outputsTool(clean, (given) => {
              outputs = { ...outputs, ...given };
            }),
            ...(planning && grant.plan
              ? [
                  planTool({
                    schema: grant.plan.schema,
                    redact: clean,
                    check: (plan) => anvil.checkPlan(link.token(), plan),
                    accept: (plan) => {
                      proposal = plan;
                    },
                  }),
                ]
              : []),
          ],
        });
        if (!planning || answer.outcome !== "done") return answer;
        if (proposal) return { outcome: "planned", plan: proposal };
        const message = `The agent ended without a proposal: ${answer.response}`;
        return { outcome: "failed", failure: { code: "agent_error", message } };
      },
    });
  } catch (error) {
    report = { outcome: "failed", failure: { code: "agent_error", message: describe(error) } };
  }

  await shown.flush();
  if (report.outcome === "done") report = { ...report, outputs };
  if (session && grant.artifacts.length) {
    const artifacts = await session
      .saveArtifacts(grant.artifacts, (artifact) => anvil.artifact(link.token(), artifact))
      .catch((error) => ({ saved: 0, problems: [clean(describe(error))] }));
    if (report.outcome === "done") report = { ...report, artifacts };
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
  const finished = !canceled;
  if (finished) await anvil.finish(link.token(), cleaned(report, clean));
  over = true;
  clearTimeout(nextBeat);
  await beating;
  return finished;
}

async function work(user: AgentUser, anvil: Anvil, code: string, holdToken: (token: () => string) => void) {
  await installIdentity();
  await prepare(user);
  const first = await anvil.boot(code);
  const link = connect(anvil, first.workerToken, { show: desktopOf(user), control: ownerControl() });
  holdToken(link.token);

  let session: ThreadSession | null = null;
  const open = async (repository: TurnGrant["repository"]) => {
    session ??= await openSession({
      threadId: first.threadId,
      cwd: user.workspace,
      user: { uid: user.uid, gid: user.gid },
      storage: { ...first.storage, credentials: () => anvil.storage(link.token()) },
      repository,
    });
    return session;
  };

  if (first.purpose === "save") {
    await (await open(null)).save(first.turnId);
    return;
  }
  let grant: TurnGrant | null = first;
  while (grant) {
    console.log(`Thread ${grant.threadId} started turn ${grant.turnId}`);
    const finished = await runTurn({ user, grant, anvil, link, open });
    console.log(`Thread ${grant.threadId} ended turn ${grant.turnId}`);
    grant = finished ? await link.nextTurn() : null;
  }
}

const user = await agentUser();
const { url, code } = await takeBootFile();
const anvil = anvilClient(url);
let token = () => code;
let problem: string | undefined;
try {
  await work(user, anvil, code, (current) => {
    token = current;
  });
} catch (error) {
  problem = redactor([])(describe(error));
  console.error(problem);
}
await anvil.leave(token(), problem).catch((error) => console.error(describe(error)));
process.exit(problem ? 1 : 0);
