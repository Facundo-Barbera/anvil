import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chown, lstat, mkdir, symlink } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { setupReports, type Direct, type ServerGrant, type ServerReport } from "@anvil/protocol";
import { git, installIdentity, relayAddress } from "../repo/git.js";
import { checkout } from "../repo/workspace.js";
import { pause, post, surely, TURN_TIMEOUT } from "./anvil.js";
import { automaticInstall } from "./dependencies.js";
import { commandEnvironment, type AgentUser } from "./environment.js";
import { gitHubRelayOf, repositoryOf } from "./github.js";
import { redactor } from "./redact.js";
import { readSecrets } from "./secrets.js";
import { serverGate } from "./server-gate.js";

// The program of a container on Fargate that runs the dev server of a project. The website started it with a code that
// works once, for a few minutes. What it runs has another user, and so sees neither that code nor the ticket.
const AGENT = "anvil-agent";
const MINUTE = 60_000;
const INSTALL_LIMIT = 20 * MINUTE;
const READY_LIMIT = 10 * MINUTE;
const LOOK = 1000;
const IDLE_LOOK = 10_000;
// Of the end of the log, which the page shows after a failure.
const SHOWN = 3000;

class ServerFailure extends Error {}

const { ANVIL_BOOT, ANVIL_DISK = "/disk", ANVIL_IDLE_MS, ANVIL_PORT } = process.env;
const { url, code, setup: reportsTo } = JSON.parse(ANVIL_BOOT ?? "{}") as { url: string; code: string; setup?: Direct };
const idleLimit = Number(ANVIL_IDLE_MS);

const keys = [code, ...(reportsTo ? [reportsTo.key] : [])];
let redact = redactor(keys);
let log = "";
function say(line: string) {
  const text = redact.clean(line);
  console.log(text);
  log = `${log}${text}\n`.slice(-SHOWN);
}

const setup = setupReports(reportsTo, { clean: (text) => redact.clean(text) });

const endpoint = (name: string) => new URL(`/api/servers/${name}`, url);

let running: ChildProcess | null = null;
const end = (signal: NodeJS.Signals) => {
  if (running?.pid && running.exitCode === null && running.signalCode === null) process.kill(-running.pid, signal);
};

// In a group of its own, so that everything it starts ends with it.
function run(command: string, user: AgentUser, env: Record<string, string>) {
  say(`$ ${command}`);
  const child = spawn("/bin/bash", ["-c", command], {
    cwd: user.workspace,
    env: env as NodeJS.ProcessEnv,
    uid: user.uid,
    gid: user.gid,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  running = child;
  for (const stream of [child.stdout, child.stderr]) createInterface({ input: stream }).on("line", say);
  return new Promise<string>((resolve) => {
    child.once("error", (error) => resolve(error.message));
    child.once("close", (status, signal) => resolve(status === null ? `it ended with ${signal}` : `it ended with code ${status}`));
  });
}

async function devUser(): Promise<AgentUser> {
  const id = (flag: string) => Number(execFileSync("id", [flag, AGENT], { encoding: "utf8" }));
  const home = `/home/${AGENT}`;
  // On the disk that stays when the server stops. The usual place leads there.
  const workspace = path.join(ANVIL_DISK, "workspace");
  const user = { uid: id("-u"), gid: id("-g"), home, workspace };
  await mkdir(workspace, { recursive: true });
  await chown(workspace, user.uid, user.gid);
  const usual = path.join(home, "workspace");
  if (!(await lstat(usual).catch(() => null))) await symlink(workspace, usual);
  return user;
}

// The files of the last run stay. They only move on to what the branch has now if nothing in them is in the way. Returns
// what became of them, or null if there were none and the repository was cloned.
async function getCode(user: AgentUser, repository: string, branch: string) {
  const { workspace } = user;
  const from = [`${relayAddress(repository)}.git`, `refs/heads/${branch}`];
  if (await lstat(path.join(workspace, ".git")).catch(() => null)) {
    const works = (args: string[]) => git(workspace, args, user).then(() => true, () => false);
    const kept = !(await works(["fetch", "--quiet", ...from]))
      ? `The files of the last run are here. The latest commits of ${branch} could not be fetched`
      : (await works(["merge", "--quiet", "--ff-only", "FETCH_HEAD"]))
        ? `The files of the last run are here, with the latest commits of ${branch}`
        : `The files of the last run are here. The latest commits of ${branch} did not fit on top of them`;
    say(kept);
    return kept;
  }
  await checkout(repository, workspace, user);
  await git(workspace, ["fetch", "--quiet", ...from], user);
  await git(workspace, ["checkout", "--quiet", "-B", branch, "FETCH_HEAD"], user);
  say(`Got ${repository}, branch ${branch}, at ${await git(workspace, ["rev-parse", "--short", "HEAD"], user)}`);
  return null;
}

// Without a path that says it, an answer of any kind is enough.
const answers = (port: number, ready: string | null) =>
  fetch(`http://localhost:${port}${ready ?? "/"}`, { redirect: "manual", signal: AbortSignal.timeout(30_000) }).then(
    async (response) => {
      await response.body?.cancel();
      return ready === null || response.status < 400;
    },
    () => false,
  );

async function serve({ repository: grant, branch, install: declared, dev, secrets, token, openKey, openUrl }: ServerGrant, report: (what: ServerReport) => Promise<unknown>) {
  setup.end("connect");
  setup.begin("secrets");
  const gate = serverGate({ openKey, openUrl, port: dev.port });
  await gate.listen(ANVIL_PORT ? Number(ANVIL_PORT) : undefined);
  const user = await devUser();
  const values = await readSecrets(secrets);
  redact = redactor([...keys, token, openKey, ...Object.values(values)]);
  const repository = repositoryOf(grant);
  const env = { ...commandEnvironment(user, false, repository), ...values };

  setup.end("secrets");
  setup.begin("code");
  await installIdentity();
  await gitHubRelayOf(user, () => token).use(grant);
  const kept = await getCode(user, repository, branch);
  if (kept) setup.skip("code", kept);
  else setup.end("code");

  const install = declared ?? (await automaticInstall(user.workspace))?.join(" ");
  if (!install) setup.skip("dependencies", "There is nothing to install");
  else {
    setup.begin("dependencies");
    const late = setTimeout(() => end("SIGKILL"), INSTALL_LIMIT);
    const ended = await run(install, user, env);
    clearTimeout(late);
    if (ended !== "it ended with code 0") throw new ServerFailure(`${install} failed: ${ended}`);
    setup.end("dependencies");
  }

  setup.begin("server");
  let over: string | null = null;
  const ended = run(dev.run, user, env).then((how) => (over = how));
  const started = Date.now();
  while (!(await answers(dev.port, dev.ready))) {
    if (over) throw new ServerFailure(`${dev.run} failed: ${over}`);
    if (Date.now() - started > READY_LIMIT) throw new ServerFailure(`${dev.run} did not answer at port ${dev.port}${dev.ready ?? ""} within ${READY_LIMIT / MINUTE} minutes`);
    await pause(LOOK);
  }
  gate.setReady();
  setup.end("server");
  setup.finish();
  say(`Ready after ${Math.round((Date.now() - started) / 1000)} s`);
  await report({ state: "ready" });

  const idle = new Promise<null>((resolve) => {
    const timer = setInterval(() => {
      if (gate.idleFor() < idleLimit) return;
      clearInterval(timer);
      resolve(null);
    }, IDLE_LOOK);
  });
  const how = await Promise.race([ended, idle]);
  if (how !== null) throw new ServerFailure(`${dev.run} ended by itself: ${how}`);
  say(`Nobody used it for ${Math.round(idleLimit / MINUTE)} minutes`);
}

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    end("SIGTERM");
    // What it runs has a moment to write its files.
    setTimeout(() => {
      end("SIGKILL");
      process.exit(0);
    }, 10_000).unref();
    void (async () => {
      while (running && running.exitCode === null && running.signalCode === null) await pause(200);
      process.exit(0);
    })();
  });
}

setup.end("worker");
setup.begin("connect");
const grant = await surely(async () => (await (await post(endpoint("boot"), code, {}, TURN_TIMEOUT)).json()) as ServerGrant);
const report = (what: ServerReport) => surely(() => post(endpoint("report"), grant.token, what, TURN_TIMEOUT));
let last: ServerReport = { state: "idle" };
try {
  await serve(grant, report);
} catch (error) {
  const reason = error instanceof Error ? error.message : "Unknown error";
  say(reason);
  setup.fail(reason);
  await setup.sent();
  last = { state: "failed", log: log.trim() };
}
// anvil stops the task, and first sends nobody here any more.
await report(last).catch((error: unknown) => say(error instanceof Error ? error.message : "Unknown error"));
end("SIGTERM");
await pause(MINUTE / 2);
end("SIGKILL");
process.exit(0);
