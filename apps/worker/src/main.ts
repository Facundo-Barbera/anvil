import { execFile, execFileSync } from "node:child_process";
import { chown, mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { format, promisify } from "node:util";
import { runAgent, SignInError, type AgentRuntime } from "./agent.js";
import { artifactsTool } from "./artifacts.js";
import { downloadAttachments } from "./attachments.js";
import { anvilClient, databaseClient, pause, pauseAfter, Refused } from "./anvil.js";
import { inbox } from "./inbox.js";
import { installIdentity } from "../repo/git.js";
import { claudeRuntime } from "./claude.js";
import { ownerControl, type OwnerControl } from "./control.js";
import { installDeclared, installDependencies } from "./dependencies.js";
import type { Commands } from "./isolated.js";
import { desktopOf } from "./desktop.js";
import { commandEnvironment, type AgentUser } from "./environment.js";
import { interruptedTurn, journalOf, turnEnded, turnStarted } from "./last-turn.js";
import { gitHubRelayOf, repositoryOf } from "./github.js";
import { land, removeSecrets } from "./landing.js";
import { modelCalls } from "./model-calls.js";
import { outputsTool } from "./outputs.js";
import { openCodeRuntime } from "./opencode.js";
import { mockupTools } from "./mockups.js";
import { planTool } from "./plan.js";
import { agentNames, defaultChoice, readChoice, setupReports, type AgentModel, type Direct, type FinishReport, type HeartbeatReply, type ModelCalls, type Setup, type SetupReports, type TurnGrant, type TurnMessage } from "@anvil/protocol";
import { agentProcesses } from "./processes.js";
import { progress } from "./progress.js";
import { finder, redactor } from "./redact.js";
import { readSecrets, removeSecretsFile, writeSecretsFile } from "./secrets.js";
import { instructions } from "./instructions.js";
import { openSession, type ThreadSession } from "./session.js";
import { stallWatch } from "./stall.js";
import { runSteps } from "./steps.js";
import { applyTemplate } from "./template.js";
import { historyTool, type WorkerTool } from "./tools.js";
import { shareTurboCache } from "./turbo.js";
import { readVitals } from "./vitals.js";

const BOOT_FILE = "/run/anvil/boot.json";
const AGENT = "anvil-agent";
const setupScript = (name: Setup) => fileURLToPath(new URL(`../setup/${name}.sh`, import.meta.url));
// What a worker has to tell it tells at once. This is how soon it hears of a message, a stop or the desktop. While the
// agent has messages to read it asks as often as LOOK, because somebody can want one back.
const HEARTBEAT = 5_000;
const LOOK = 2_000;
const FIGURES = 10_000;
// The database hears every heartbeat. The website, whose computing time is limited, only gets what it has to act on at
// once, the calls to the model once a minute, and the token of the worker once an hour to renew it.
const TELL = 60_000;
const RENEW = 60 * 60_000;
// The machine is deleted once nobody wrote or watched its desktop for 10 minutes. So while it waits it saves again this often,
// because what the agent left running, or a person on the desktop, can change files after the turn.
const SAVE_AGAIN = 9 * 60_000;

// Set while the worker saves without a turn.
let saving = false;

// A log can have a fence of its own.
const fenced = (log: string) => `~~~~~~\n${log}\n~~~~~~`;
// Of the turn that runs, or of the last one.
let redact = redactor([]);
const clean = (text: string) => redact.clean(text);
for (const method of ["log", "error"] as const) {
  const write = console[method].bind(console);
  console[method] = (...said) => write(clean(format(...said)));
}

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
  const boot = JSON.parse(await readFile(BOOT_FILE, "utf8")) as { url: string; code: string; setup?: Direct };
  await rm(BOOT_FILE);
  return boot;
}

type Anvil = ReturnType<typeof anvilClient>;

type Database = ReturnType<typeof databaseClient>;

type Beat = {
  turn: number;
  step: number;
  delivered: { read: string[]; removed: string[] };
  told: ModelCalls;
  knows: (messages: string[]) => boolean;
  ends: boolean;
};

const wantedBack = (messages: TurnMessage[]) => messages.filter(({ removing }) => removing).map(({ id }) => id);

type Desktop = { show: ReturnType<typeof desktopOf>; control: OwnerControl };

function connect(anvil: Anvil, database: Database, firstToken: string, { show, control }: Desktop) {
  let token = firstToken;
  let heardAt = 0;
  const renew = (next: string) => {
    token = next;
    heardAt = Date.now();
    anvil.keep(token);
  };
  renew(firstToken);
  const follow = ({ desktop, controlled, crash }: Pick<HeartbeatReply, "desktop" | "controlled" | "crash">) => {
    if (crash === "machine") execFileSync("systemctl", ["poweroff", "--force", "--force"]);
    if (crash) process.kill(process.pid, "SIGKILL");
    control.change(controlled);
    void show(desktop);
  };
  return {
    control,
    token: () => token,
    async beat({ turn, step, delivered, told, knows, ends }: Beat): Promise<{ working: boolean; messages: TurnMessage[] | null; removing: string[]; reported: boolean }> {
      const vitals = await readVitals();
      const since = Date.now() - heardAt;
      if (!delivered.read.length && !delivered.removed.length && since < RENEW && !(told.calls.length && (ends || since >= TELL))) {
        const seen = await database.beat(turn, step, vitals);
        if (seen) follow(seen);
        if (seen?.working && knows(seen.messages)) return { working: true, messages: [], removing: seen.removing ?? [], reported: false };
      }
      try {
        const reply = await anvil.heartbeat(token, step, delivered.read, delivered.removed, told, vitals);
        renew(reply.workerToken);
        follow(reply);
        return { working: reply.continue, messages: reply.messages, removing: wantedBack(reply.messages), reported: true };
      } catch (error) {
        return { working: !(error instanceof Refused), messages: null, removing: [], reported: false };
      }
    },
    async nextTurn(turn: number, saveAgain: () => Promise<void>): Promise<TurnGrant | null> {
      let figuresAt = 0;
      let savedAt = Date.now();
      for (let failures = 0; ; ) {
        const vitals = Date.now() - figuresAt >= FIGURES ? await readVitals() : null;
        if (vitals) figuresAt = Date.now();
        const seen = await database.wait(turn, vitals);
        if (seen) follow(seen);
        if (seen && !seen.ready && Date.now() - heardAt < RENEW) {
          failures = 0;
          if (Date.now() - savedAt >= SAVE_AGAIN) {
            await saveAgain();
            savedAt = Date.now();
          }
          await pause(LOOK);
          continue;
        }
        try {
          const reply = await anvil.next(token, vitals);
          renew(reply.turn?.workerToken ?? reply.workerToken);
          follow(reply);
          if (reply.turn || reply.leave) return reply.turn;
        } catch (error) {
          if (error instanceof Refused) throw error;
        }
        await pause(pauseAfter(failures++));
      }
    },
  };
}

type OfTurn = Pick<TurnGrant, "repository" | "ownerId">;

type Turn = {
  user: AgentUser;
  runtime: AgentRuntime;
  grant: TurnGrant;
  anvil: Anvil;
  database: Database;
  link: ReturnType<typeof connect>;
  processes: ReturnType<typeof agentProcesses>;
  github: ReturnType<typeof gitHubRelayOf>;
  open: (grant: OfTurn) => Promise<ThreadSession>;
  // Says nothing any more once the first turn began.
  setup: SetupReports;
};

// The end of an output tells more than its beginning.
const LAST_WORDS = 300;
const lastWords = (output: string) => output.trim().slice(-LAST_WORDS);

function reportCode({ source, cloned }: ThreadSession, setup: SetupReports) {
  if (source === "snapshot") setup.end("code", "done", cloned ? "Cloned, with the saved work on top of it" : "Restored the saved files");
  else if (cloned) setup.end("code");
  else setup.skip("code", source === "disk" ? "The files are still on the disk of this machine" : "This thread has no repository");
}

function cleaned(report: FinishReport): FinishReport {
  switch (report.outcome) {
    case "done":
      return { ...report, response: clean(report.response) };
    case "planned":
      return report;
    case "failed":
      return { outcome: "failed", failure: { ...report.failure, message: clean(report.failure.message) } };
  }
}

async function runTurn({ user, runtime, grant, anvil, database, link, processes, github, open, setup }: Turn) {
  const turn = Number(grant.turnId);
  await turnStarted(turn);
  const abort = new AbortController();
  let step = grant.steps[0]?.index ?? 0;
  let canceled = false;
  let over = false;
  let nextBeat: NodeJS.Timeout | undefined;
  let failures = 0;
  type News = { messages: TurnMessage[]; removing: string[] } | null;
  let beating: Promise<News> | null = null;
  let following: Promise<News> | null = null;
  const repository = grant.repository && repositoryOf(grant.repository);
  const commands: Commands = { env: commandEnvironment(user, grant.desktop, repository), clean };
  let holdsSecret: ReturnType<typeof finder> = null;
  let secrets: { names: string[]; file: string | null } = { names: [], file: null };
  const measured = modelCalls();
  const chosen = { now: readChoice(grant) ?? defaultChoice };
  const shown = progress(
    async (update) => {
      if (!(await database.progress(turn, update))) await anvil.progress(link.token(), update);
    },
    () => redact,
  );
  const stall = stallWatch((found) => database.stall(turn, found), () => redact);
  const box = inbox({
    fetchFiles: ({ attachments }) => downloadAttachments(attachments, abort.signal),
    onRead(id) {
      shown.got(id);
      stall.moved();
      void beat();
    },
  });
  // Until the conversation was read, nobody knows which messages it already holds.
  let taking = false;
  let ends = false;
  const sendBeat = async () => {
    // While its owner has the desktop, the agent waits for a person who is there.
    if (link.control.taken().aborted) stall.moved();
    void stall.look();
    const read = box.unreported();
    const told = measured.unsent();
    const knows = (ids: string[]) => !taking || box.knows(ids);
    const { working, messages, removing, reported } = await link.beat({ turn, step, delivered: read, told, knows, ends });
    if (reported) {
      box.reported(read);
      measured.sent(told);
    }
    failures = messages || !working ? 0 : failures + 1;
    if (!working) {
      canceled = true;
      abort.abort();
    }
    clearTimeout(nextBeat);
    if (!over) nextBeat = setTimeout(beat, Math.max(box.unread().length ? LOOK : HEARTBEAT, failures && pauseAfter(failures)));
    return working && messages ? { messages, removing } : null;
  };
  // One at a time. Whoever needs one while another is on its way gets the next one, together with all others who do.
  const oneBeat = () => {
    beating ??= sendBeat().finally(() => (beating = null));
    return beating;
  };
  const beat = async () => {
    following ??= beating && beating.then(() => {
      following = null;
      return oneBeat();
    });
    const news = await (following ?? oneBeat());
    if (!taking || !news) return;
    await box.offer(news.messages);
    if (!news.removing.length) return;
    await box.withdraw(news.removing);
    // Whoever wants one back waits for this answer.
    if (box.unreported().removed.length) void beat();
  };
  void beat();
  let session: ThreadSession | null = null;
  let report: FinishReport;
  let outputs: Record<string, unknown> = {};
  // What of the environment of the project did not work. The agent hears of it, and works without.
  const problems: string[] = [];
  const { template, install } = grant.environment ?? {};
  const prepareEnvironment = async () => {
    if (!template) return setup.skip("environment", "The project has no image or template of its own");
    setup.begin("environment");
    const broken = await applyTemplate(template, abort.signal);
    if (broken === "present") return setup.skip("environment", "The machine already started with it");
    if (broken === "applied") return setup.end("environment", "done", "There was no image with it yet, so it was installed here");
    const log = clean(broken.log);
    setup.end("environment", "failed", `The work goes on without it. ${lastWords(log)}`);
    problems.push(`Not everything in .anvil/environment.yml could be installed on this machine. Work with what there is, and tell the person if it matters. The end of the log:\n\n${log}`);
    if (broken.fresh) shown.say(`The environment of this project was not installed completely, and the work goes on without it. The end of the log:\n\n${fenced(log)}`);
  };
  const prepareDependencies = async (again: boolean) => {
    setup.begin("dependencies");
    const installed = install ? await installDeclared(user, install, commands, abort.signal, again) : await installDependencies(user, commands, abort.signal);
    // Who stopped the thread also ended the install, which did not fail then.
    abort.signal.throwIfAborted();
    if (installed === "nothing") return setup.skip("dependencies", "There is nothing to install");
    if (installed === "done") return setup.end("dependencies");
    const { output } = installed;
    setup.end("dependencies", "failed", `The work goes on without them. ${lastWords(output)}`);
    if (!install) return;
    problems.push(`\`${install}\` failed before you started. The end of its output:\n\n${output}`);
    shown.say(`\`${install}\` failed, and the work goes on without it. The end of its output:\n\n${fenced(output)}`);
  };
  const prepareServices = async () => {
    if (!grant.setup.length) return setup.skip("services", "The project needs none");
    setup.begin("services", grant.setup.join(", "));
    await Promise.all(grant.setup.map(async (name) => {
      try {
        await promisify(execFile)("bash", [setupScript(name)], { signal: abort.signal });
      } catch (error) {
        abort.signal.throwIfAborted();
        const said = (error as { stderr?: string }).stderr?.trim() || describe(error);
        setup.end("services", "failed", `${name} did not start. ${lastWords(clean(said))}`);
        setup.abandon("Interrupted, because a service did not start");
        throw error;
      }
    }));
    setup.end("services");
  };
  const agent = agentNames[runtime.agent];
  // anvil keeps the models that an agent has, so that people can choose one before its session begins.
  let offered = "";
  const offer = (models: AgentModel[]) => {
    const said = JSON.stringify(models);
    if (!models.length || said === offered) return;
    offered = said;
    anvil.models(link.token(), { models }).catch((error) => console.error(`The models were not sent: ${describe(error)}`));
  };
  const askAgent = (opened: ThreadSession, prompt: string, planning: boolean, tools: WorkerTool[] = []) =>
    runAgent({
      runtime,
      desktop: grant.desktop,
      repository,
      secrets,
      prompt,
      chosen,
      instructions: instructions(grant, runtime.agent, secrets.names, problems),
      signal: abort.signal,
      control: link.control,
      session: opened,
      planning,
      inbox: box,
      checkInbox: () => beat(),
      observe(events) {
        setup.end("agent");
        setup.finish();
        for (const event of events) {
          if (!event.helper) shown.observe(event);
          stall.observe(event);
        }
      },
      calls: measured,
      offers: offer,
      tools: [
        ...processes(commands, box),
        artifactsTool(user.workspace, (paths) =>
          opened.saveArtifacts(paths, (artifact) => anvil.artifact(link.token(), artifact), clean),
        ),
        outputsTool((given) => redact.cleanAll(given), (given) => {
          outputs = { ...outputs, ...given };
        }),
        historyTool((wanted) => anvil.history(link.token(), wanted)),
        ...mockupTools({ repo: { dir: user.workspace, user }, clean, ask: (wanted) => anvil.mockups(link.token(), wanted) }),
        ...tools,
      ],
    }, agent);
  try {
    await runtime.prepare();
    const opened = await open(grant);
    session = opened;
    reportCode(opened, setup);
    setup.begin("secrets");
    const credential = await runtime.signIn(grant);
    const values = { ...(await readSecrets(grant.secrets)), ...grant.variables };
    redact = redactor([...(credential ? [credential] : []), grant.workerToken, database.key, ...(reportsTo ? [reportsTo.key] : []), ...(grant.repository ? [grant.repository.token] : []), ...Object.values(values)]);
    holdsSecret = finder(Object.values(values));
    // The names that break the machine cannot be stored, so nothing of the environment of a command is lost here.
    commands.env = { ...commands.env, ...values };
    secrets = { names: Object.keys(values).sort(), file: await writeSecretsFile(values, user) };
    await downloadAttachments(grant.attachments, abort.signal);
    const earlier = grant.messages.filter((message) => message.offered).map(({ id }) => id);
    if (earlier.length) box.recall(await opened.holds(earlier));
    // The choice of the turn already counts the messages that came before it.
    await box.offer(grant.messages.map((message) => ({ ...message, model: null })));
    await box.withdraw(wantedBack(grant.messages));
    taking = true;
    setup.end("secrets");
    await prepareEnvironment();
    await Promise.all([prepareDependencies(false), prepareServices()]);
    if (grant.steps[0] && "run" in grant.steps[0]) {
      setup.skip("agent", "The commands of the project run first");
      setup.finish();
    } else setup.begin("agent");

    report = await runSteps({
      steps: grant.steps,
      user,
      commands,
      signal: abort.signal,
      begin(index) {
        step = index;
        stall.moved();
        void beat();
      },
      async askAgent(prompt, planning) {
        let proposal: Record<string, unknown> | null = null;
        const answer = await askAgent(opened, prompt, planning, planning && grant.plan
          ? [
              planTool({
                schema: grant.plan.schema,
                clean: (plan) => redact.cleanAll(plan),
                check: (plan) => anvil.checkPlan(link.token(), plan),
                accept: (plan) => {
                  proposal = plan;
                },
              }),
            ]
          : []);
        if (!planning || answer.outcome !== "done") return answer;
        if (proposal) return { outcome: "planned", plan: proposal };
        const message = `The agent ended without a proposal: ${answer.response}`;
        return { outcome: "failed", failure: { code: "agent_error", message } };
      },
    });
  } catch (error) {
    report = { outcome: "failed", failure: { code: error instanceof SignInError ? "session_failed" : "agent_error", message: describe(error) } };
    setup.fail(canceled ? "The thread was stopped" : describe(error));
  }

  await shown.flush();
  if (session && grant.artifacts.length) {
    const artifacts = await session
      .saveArtifacts(grant.artifacts, (artifact) => anvil.artifact(link.token(), artifact), clean)
      .catch((error) => ({ saved: 0, problems: [clean(describe(error))] }));
    if (report.outcome === "done") report = { ...report, artifacts };
  }

  // A message that was read must not start another turn.
  const untold = () => !canceled && (box.unreported().read.length > 0 || box.unreported().removed.length > 0 || measured.unsent().calls.length > 0);
  let finished = false;
  let unresolved: string | null = null;
  let refusedCommit: string | null = null;
  // Again each time the default branch moved and conflicts with the commits, until they land or the agent gives up.
  for (let again = false; ; again = true) {
    if (report.outcome === "done") report = { ...report, outputs };
    if (session && report.outcome === "done" && grant.repository?.access === "write") {
      const opened = session;
      const found = await opened.saveCommits(holdsSecret).catch((error) => ({ error: clean(describe(error)) }));
      if (found && "error" in found) report = { ...report, delivery: found };
      else if (found?.secretsIn.length) {
        const { commit, secretsIn } = found;
        const places = secretsIn.map(clean);
        console.log(`The commits have the value of a secret in ${places.join(", ")}`);
        // The same commits again mean that the agent changed nothing.
        const answered = commit === refusedCommit
          ? { unresolved: "The agent did not take it out" }
          : await removeSecrets(places, (prompt) => askAgent(opened, prompt, false)).catch((error) => ({ unresolved: describe(error) }));
        refusedCommit = commit;
        await shown.flush();
        if ("said" in answered) {
          report = { ...report, response: `${report.response}\n\n${answered.said}` };
          continue;
        }
        if ("failed" in answered) report = answered.failed;
        else {
          const why = clean(answered.unresolved) || "The agent gave no reason";
          report = { ...report, delivery: { error: `Not delivered: the commits have the value of a secret in ${places.join(", ")}. ${why}` } };
        }
      } else if (found) report = { ...report, delivery: { commit: found.commit, unresolved } };
    }
    await session
      ?.save(grant.turnId, again)
      .catch((error) => console.error(`The session was not saved: ${clean(describe(error))}`));
    ends = true;
    while (untold()) {
      await beat();
      if (untold()) await pause(pauseAfter(failures));
    }
    finished = !canceled;
    if (!finished) break;
    const { conflict } = await anvil.finish(link.token, cleaned(report), async (why) => {
      shown.say(`The work is done and its commits are saved, but they could not be delivered yet: ${why}. anvil tries again until it works.`);
      await shown.flush();
    });
    if (!conflict || !session || report.outcome !== "done") break;

    ends = false;
    const opened = session;
    await github.use(conflict.repository);
    const landed = await land({
      conflict,
      session: opened,
      ask: (prompt) => askAgent(opened, prompt, false),
      installDependencies: () => prepareDependencies(true),
    }).catch((error) => ({ unresolved: describe(error) }));
    await shown.flush();
    if ("failed" in landed) report = landed.failed;
    else if ("unresolved" in landed) unresolved = clean(landed.unresolved) || "The agent gave no reason";
    else if (landed.said) report = { ...report, response: `${report.response}\n\n${landed.said}` };
  }
  over = true;
  clearTimeout(nextBeat);
  await following;
  await beating;
  clearTimeout(nextBeat);
  await removeSecretsFile();
  await turnEnded();
  return finished;
}

async function work(user: AgentUser, anvil: Anvil, code: string, setup: SetupReports, holdToken: (token: () => string) => void) {
  await installIdentity();
  // Before anything that an agent could sign in with is on the machine.
  await claudeRuntime(user).prepare();
  const first = await anvil.boot(code);
  const runtime = (first.agent === "opencode" ? openCodeRuntime : claudeRuntime)(user);
  const database = databaseClient(first.direct);
  const link = connect(anvil, database, first.workerToken, { show: desktopOf(user), control: ownerControl() });
  holdToken(link.token);

  const interrupted = await interruptedTurn();
  if (interrupted) {
    await anvil
      .journal(link.token(), journalOf(interrupted))
      .catch((error) => console.error(`The log of the lost machine was not sent: ${describe(error)}`));
  }

  const processes = agentProcesses(user);
  let session: ThreadSession | null = null;
  const github = gitHubRelayOf(user, link.token);
  const open = async ({ repository: grant, ownerId }: OfTurn) => {
    if (grant) await github.use(grant);
    setup.end("connect");
    setup.begin("code");
    const repository = grant && repositoryOf(grant);
    if (session) return session;
    session = await openSession({
      threadId: first.threadId,
      cwd: user.workspace,
      user: { uid: user.uid, gid: user.gid },
      storage: { ...first.storage, credentials: () => anvil.storage(link.token()) },
      repository,
      runtime,
    });
    if (repository) {
      await shareTurboCache(user, repository, ownerId).catch((error) => console.error(`No shared turbo cache: ${describe(error)}`));
    }
    return session;
  };

  // A save that fails here makes the worker leave and say why, and the machine is kept until one works.
  const saveOnly = async (opened: ThreadSession, turnId: string) => {
    saving = true;
    const from = Date.now();
    await opened.save(turnId, true);
    console.log(`Saved the work again in ${Date.now() - from} ms`);
  };
  if (first.purpose === "save") return saveOnly(await open({ repository: null }), first.turnId);
  let grant: TurnGrant | null = first;
  while (grant) {
    console.log(`Thread ${grant.threadId} started turn ${grant.turnId}`);
    const finished = await runTurn({ user, runtime, grant, anvil, database, link, processes, github, open, setup });
    console.log(`Thread ${grant.threadId} ended turn ${grant.turnId}`);
    const turnId: string = grant.turnId;
    grant = finished
      ? await link.nextTurn(Number(turnId), async () => {
          if (!session) return;
          await saveOnly(session, turnId);
          saving = false;
        })
      : null;
  }
}

const user = await agentUser();
const { url, code, setup: reportsTo } = await takeBootFile();
if (reportsTo) redact = redactor([reportsTo.key]);
const setup = setupReports(reportsTo, { clean });
setup.end("worker");
setup.begin("connect");
const anvil = anvilClient(url);
let token = () => code;
let problem: string | undefined;
let refused = false;
try {
  await work(user, anvil, code, setup, (current) => {
    token = current;
  });
} catch (error) {
  problem = clean(describe(error));
  refused = error instanceof Refused;
  // anvil refused it for a reason that the thread has.
  setup.fail(refused ? undefined : problem);
  console.error(problem);
}
// The boot code works once. If it was refused while a turn was open, the machine started again by itself.
const interrupted = refused ? await interruptedTurn() : null;
await setup.sent();
const leaving = interrupted
  ? { message: "The machine started again by itself during the work.", lost: true, turn: interrupted.turn }
  : { message: problem, saving };
await anvil.leave(token(), leaving).catch((error) => console.error(describe(error)));
process.exit(problem ? 1 : 0);
