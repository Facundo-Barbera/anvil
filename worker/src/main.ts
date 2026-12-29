import { execFileSync } from "node:child_process";
import { chown, mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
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
import type { BootGrant, FinishReport } from "./protocol.js";
import { redactor } from "./redact.js";

const BOOT_FILE = "/run/anvil/boot.json";
const AGENT = "anvil-agent";
const HEARTBEAT = 30_000;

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

async function work(user: AgentUser, grant: BootGrant, anvil: ReturnType<typeof anvilClient>) {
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
  let report: FinishReport;
  try {
    const claudeToken = await readClaudeToken(grant.claude);
    clean = redactor([claudeToken, grant.workerToken]);
    report = await runAgent({ user, claudeToken, prompt: grant.prompt, model: grant.model, abort });
  } catch (error) {
    report = {
      outcome: "failed",
      failure: expired
        ? { code: "time_limit", message: "The thread reached its time limit" }
        : { code: "agent_error", message: describe(error) },
    };
  } finally {
    clearTimeout(limit);
    clearInterval(beat);
  }

  if (canceled) return;
  await anvil.finish(
    grant.workerToken,
    report.outcome === "done"
      ? { outcome: "done", response: clean(report.response) }
      : { outcome: "failed", failure: { ...report.failure, message: clean(report.failure.message) } },
  );
}

try {
  const user = await agentUser();
  const { url, code } = await takeBootFile();
  const anvil = anvilClient(url);
  await prepare(user).catch(async (error) => {
    await anvil.finish(code, {
      outcome: "failed",
      failure: { code: "boot_failed", message: describe(error) },
    });
    throw error;
  });
  const grant = await anvil.boot(code);
  console.log(`Thread ${grant.threadId} started`);
  await work(user, grant, anvil);
  console.log(`Thread ${grant.threadId} ended`);
} catch (error) {
  console.error(redactor([])(describe(error)));
  process.exitCode = 1;
}
