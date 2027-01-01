import "server-only";
import { createHmac, randomBytes } from "node:crypto";
import {
  openTicketText,
  RepositoryError,
  serverPages,
  serverPaths,
  type Boot,
  type BuiltContainer,
  type Direct,
  type ObservedServer,
  type ServerGrant,
  type ServerReport,
  type ServersReply,
  type ServersRequest,
  type SetupReports,
  type TaskTimes,
} from "@anvil/protocol";
import type { EnvironmentStore } from "./environments";
import type { RepositoryAccess } from "./github/service";
import { answer, bearer, isRecord } from "./http";
import type { TurnSecretAccess } from "./router/aws";
import { ticketOffice } from "./router/tickets";
import { secretPaths } from "./secrets";
import { beginSetup } from "./setups";
import { adminClient } from "./supabase/admin";
import { ENVIRONMENT_FILE, readEnvironment } from "./workflow/environment";
import { WorkflowError } from "./workflow/read";

const MINUTE = 60_000;
// AWS has to find room, attach the disk and get the container first.
const BOOT_WINDOW = 30 * MINUTE;
// It only works while that run is on, and one that is used can be on for long.
const TOKEN_LIFE = 365 * 24 * 60 * MINUTE;
const OPEN_WINDOW = MINUTE;
// Each question about a task takes most of a minute at the longest, and the website has 5 minutes for all of them.
const FOLLOW_FOR = 4 * MINUTE;
const LONGEST_LOG = 4000;
const BRANCH = /^(?!.*(\.\.|\/\/|@\{))[A-Za-z0-9_][\w./@+-]{0,199}(?<![./])$/;

export class ServerError extends Error {}

type ServerState = "building" | "starting" | "running" | "stopped" | "failed";

export type ProjectServer = {
  project_id: string;
  project: string;
  repository: string;
  // Its file asked for Fargate in the latest thread that read it.
  wanted: boolean;
  // Null, like the rest, while it never had a server.
  branch: string | null;
  state: ServerState | null;
  log: string | null;
  address: string | null;
  address_ready: boolean;
  updated_at: string | null;
};

type Run = { project: string; run: number };
type Row = {
  owner_id: string;
  branch: string;
  run: number;
  state: ServerState;
  address: string | null;
  address_ready: boolean;
  project: { repository: string };
};

const ON: ServerState[] = ["building", "starting", "running"];

function checked<T>(what: string, { data, error }: { data: T; error: { code: string } | null }) {
  if (error) throw new Error(`${what} failed: ${error.code}`);
  return data;
}

export async function serversOf(ownerId: string) {
  return checked("Loading the dev servers", await adminClient().rpc("dev_servers_of", { p_owner: ownerId }, { get: true })) as ProjectServer[];
}

// Whether they can run on Fargate, and whether this person decides it.
export async function serverSwitch(personId: string) {
  const admin = adminClient();
  const [state, person] = await Promise.all([
    admin.from("dev_server_switch").select("is_on").single<{ is_on: boolean }>(),
    admin.from("people").select("is_admin").eq("user_id", personId).maybeSingle<{ is_admin: boolean }>(),
  ]);
  return {
    on: checked("Loading the switch", state)!.is_on,
    canSwitch: checked("Loading the person", person)?.is_admin ?? false,
  };
}

async function load(project: string) {
  return checked(
    "Loading the dev server",
    await adminClient()
      .from("dev_servers")
      .select("owner_id, branch, run, state, address, address_ready, project:projects(repository)")
      .eq("project_id", project)
      .maybeSingle<Row>(),
  );
}

type Change = Partial<Pick<Row, "state" | "address" | "address_ready">> & { log?: string | null; container?: string };

// Only while this run is on, so that nothing late changes a newer one. Says whether it did.
async function record({ project, run }: Run, change: Change, from = ON) {
  const changed = checked(
    "Recording the dev server",
    await adminClient()
      .from("dev_servers")
      .update({ ...change, updated_at: new Date().toISOString() })
      .eq("project_id", project)
      .eq("run", run)
      .in("state", from)
      .select("run"),
  );
  return Boolean(changed?.length);
}

type Options = {
  ticketKey: string;
  url: string;
  release: Boot["release"];
  invoke: (request: unknown) => Promise<unknown>;
  environments: EnvironmentStore;
  secrets: TurnSecretAccess;
  repositories: RepositoryAccess | null;
  // Goes on after the answer, so that nobody waits for it.
  later: (work: () => Promise<void>) => void;
};

// The dev servers of projects on Fargate. The machines function starts and stops them, and each one says itself when it is
// ready and when nobody uses it.
export function devServers({ ticketKey, url, release, invoke, environments, secrets, repositories, later }: Options) {
  const tickets = ticketOffice(ticketKey);
  const issue = (kind: "server-boot" | "server", { project, run }: Run, life: number) =>
    tickets.issue(kind, { threadId: project, stateVersion: run }, new Date(Date.now() + life));
  const read = (kind: "server-boot" | "server", token: string): Run | null => {
    const ticket = tickets.read(kind, token);
    return ticket && { project: ticket.threadId, run: ticket.stateVersion };
  };
  // What signs the tickets of a run that let its owner in.
  const openKey = ({ project, run }: Run) => createHmac("sha256", ticketKey).update(`anvil:open-key:${project}:${run}`).digest("hex");

  async function ask(request: ServersRequest) {
    const reply = (await invoke(request)) as ServersReply | null;
    if (!reply) throw new ServerError("AWS did not answer. Try again.");
    if (!reply.ok) throw new ServerError(reply.message);
    return reply;
  }

  function code() {
    if (!repositories) throw new ServerError("GitHub is not connected yet.");
    return repositories;
  }

  async function declaredBy(owner: string, repository: string) {
    const files = async (paths: string[]) => ({ repository, files: await code().filesOf(owner, repository, paths) });
    const [file] = (await files([ENVIRONMENT_FILE])).files;
    const found = file ? await readEnvironment(file, files) : null;
    const dev = found?.environment.dev;
    if (!found || dev?.on !== "fargate") throw new ServerError(`${ENVIRONMENT_FILE} of ${repository} does not have "on: fargate" under dev.`);
    return { ...found, dev };
  }

  type Declared = Awaited<ReturnType<typeof declaredBy>>;

  // ECS knows the times of a task, and its container speaks for itself once it runs.
  async function followTask(task: string, setup: SetupReports) {
    let known: TaskTimes | null = null;
    // What ECS said during each step, in its own words.
    const said = { provision: [] as string[], pull: [] as string[], start: [] as string[] };
    const steps = ["provision", "pull", "start"] as const;
    for (const until = Date.now() + FOLLOW_FOR; Date.now() < until; ) {
      const reply: ServersReply = await ask({ action: "watch-server", task, known });
      if (reply.outcome !== "watched") return;
      if (!reply.times) continue;
      known = reply.times;
      const times = [known.created_at, known.pull_started_at, known.pull_stopped_at, known.started_at].map((time) => (time ? Date.parse(time) : null));
      const now = said[steps.findLast((_, index) => times[index]) ?? "provision"];
      if (now.at(-1) !== known.status) now.push(known.status);
      for (const [index, step] of steps.entries()) {
        const [began, ended] = [times[index], times[index + 1]];
        if (!began) continue;
        if (ended) setup.set(step, { state: "done", began, ended, note: said[step].length ? `ECS said ${said[step].join(", then ")}` : undefined });
        else setup.set(step, { state: "running", began, note: `ECS says ${known.status}` });
      }
      if (known.stopped_at && !known.started_at) setup.fail(known.reason ?? "AWS stopped it and did not say why");
      await setup.sent();
      if (known.started_at || known.stopped_at) return;
    }
  }

  async function launch(at: Run, { owner_id: owner, branch }: Pick<Row, "owner_id" | "branch">, { environment, template, dev }: Declared, { key: reportsTo, setup, madeAt }: { key: Direct; setup: SetupReports; madeAt: number | null }) {
    const key = environment.template?.key;
    if (key && template) await environments.keep(key, template);
    const reply = await ask({
      action: "start-server",
      server: {
        ...at,
        owner,
        branch,
        cpu: dev.cpu,
        services: environment.services,
        boot: { url, code: issue("server-boot", at, BOOT_WINDOW), release, setup: reportsTo },
        template: key ? { key, url: await environments.url(key) } : null,
        resultUrl: await environments.containerResultUrl(key),
      },
    });
    if (reply.outcome !== "started" && reply.outcome !== "building") return;
    const { container, address, address_ready } = reply;
    setup.end("request");
    if (reply.outcome === "building") setup.begin("container", "Once for each version of its environment");
    else {
      if (madeAt === null) setup.skip("container", "It is already made");
      else setup.set("container", { state: "done", ended: madeAt });
      setup.begin("provision");
      later(() => followTask(reply.task, setup));
    }
    // The new server may already have said that it is ready.
    if (reply.outcome === "building") await record(at, { state: "building", container, address, address_ready });
    else {
      await record(at, { container, address, address_ready });
      await record(at, { state: "starting" }, ["building"]);
    }
    // Somebody stopped it while AWS started it.
    if (!ON.includes((await load(at.project))?.state ?? "stopped")) await ask({ action: "stop-server", project: at.project, owner });
  }

  const known = (error: unknown) => error instanceof ServerError || error instanceof WorkflowError || error instanceof RepositoryError;

  async function launchOrFail(at: Run, row: Pick<Row, "owner_id" | "branch">, declared: () => Promise<Declared>, isNew: boolean) {
    const { key, reports: setup } = beginSetup({ project: at.project }, at.run);
    // When the container that it waited for was made. AWS can still ask for another one, so the step only ends with the answer.
    const madeAt = isNew ? null : Date.now();
    if (isNew) setup.begin("request");
    try {
      await launch(at, row, await declared(), { key, setup, madeAt });
    } catch (error) {
      const log = known(error) ? (error as Error).message : "anvil could not start it.";
      if (madeAt !== null) {
        setup.set("container", { state: "done", ended: madeAt });
        setup.begin("provision");
      }
      setup.fail(log);
      await record(at, { state: "failed", log });
      throw known(error) ? new ServerError(log) : error;
    } finally {
      later(setup.sent);
    }
  }

  async function start(owner: string, project: string, wanted: string) {
    const found = checked(
      "Loading the project",
      await adminClient().from("projects").select("repository").eq("id", project).eq("owner_id", owner).maybeSingle<{ repository: string | null }>(),
    );
    if (!found?.repository) throw new ServerError("There is no such project with a repository.");
    const { repository } = found;
    try {
      const branch = wanted || ((await code().read(owner, repository, "")) as { default_branch: string }).default_branch;
      if (!BRANCH.test(branch)) throw new ServerError("That is not the name of a branch.");
      const declared = await declaredBy(owner, repository);
      const { data: run, error } = await adminClient().rpc("begin_dev_server", {
        p_owner: owner,
        p_project: project,
        p_branch: branch,
        p_cpu: declared.dev.cpu,
      });
      if (error?.message === "dev_servers_off") throw new ServerError("Dev servers on Fargate are off.");
      if (error?.message === "dev_server_not_startable") throw new ServerError("It is already on. Stop it first.");
      if (error) throw new Error(`Starting the dev server failed: ${error.code}`);
      await launchOrFail({ project, run: run as number }, { owner_id: owner, branch }, async () => declared, true);
    } catch (error) {
      throw known(error) ? new ServerError((error as Error).message) : error;
    }
  }

  // AWS first, because a server costs money while it is on and the database may not answer. Then the machines function says within
  // a minute that it is off.
  async function stop(owner: string, project: string) {
    const reply = await ask({ action: "stop-server", project, owner });
    try {
      const row = await load(project);
      if (row?.owner_id !== owner) throw new ServerError("There is no such dev server.");
      await record({ project, run: row.run }, { state: "stopped", log: null }, [...ON, "failed"]);
    } catch (error) {
      if (error instanceof ServerError || reply.outcome !== "stopped" || !reply.tasks) throw error;
      console.error("A dev server stopped and was not recorded", error instanceof Error ? error.message : "unknown");
    }
  }

  // The first question of a container, with the code that started it. It asks again until it gets an answer.
  async function boot(request: Request) {
    const at = read("server-boot", bearer(request.headers));
    const row = at && (await load(at.project));
    if (!at || row?.run !== at.run || !["building", "starting"].includes(row.state)) return answer({ code: "unauthorized" }, 401);
    let declared: Declared;
    try {
      declared = await declaredBy(row.owner_id, row.project.repository);
    } catch (error) {
      if (!known(error)) throw error;
      await record(at, { state: "failed", log: (error as Error).message });
      return answer({ code: "not_possible" }, 409);
    }
    // The task has its address in the network now. An error makes it ask again.
    await ask({ action: "route-server", project: at.project });
    const { run, port, ready } = declared.dev;
    const { repository } = row.project;
    const token = issue("server", at, TOKEN_LIFE);
    const grant: ServerGrant = {
      token,
      repository: code().cloneGrant(repository, "read", token),
      branch: row.branch,
      install: declared.environment.install,
      dev: { run, port, ready },
      secrets: (await secrets(at.project, await secretPaths(row.owner_id, at.project))) ?? null,
      openKey: openKey(at),
      openUrl: `${url}${serverPages.open}?project=${at.project}`,
    };
    return answer(grant);
  }

  function readReport(value: unknown): ServerReport | null {
    if (!isRecord(value)) return null;
    if (value.state === "ready" || value.state === "idle") return { state: value.state };
    return value.state === "failed" && typeof value.log === "string" ? { state: "failed", log: value.log.slice(-LONGEST_LOG) } : null;
  }

  async function report(request: Request) {
    const at = read("server", bearer(request.headers));
    if (!at) return answer({ code: "unauthorized" }, 401);
    const said = readReport(await request.json().catch(() => null));
    if (!said) return answer({ code: "invalid_input" }, 400);
    if (said.state === "ready") {
      await record(at, { state: "running" }, ["building", "starting"]);
      return answer({ ok: true });
    }
    const row = await load(at.project);
    if (row?.run !== at.run || !ON.includes(row.state)) return answer({ ok: true });
    await ask({ action: "stop-server", project: at.project, owner: row.owner_id });
    await record(at, said.state === "idle" ? { state: "stopped", log: null } : { state: "failed", log: said.log });
    return answer({ ok: true });
  }

  return {
    start,
    boot,
    report,
    stop,

    async switch(person: string, on: boolean) {
      const done = checked("Changing the switch", await adminClient().rpc("switch_dev_servers", { p_person: person, p_on: on }));
      if (!done) throw new ServerError("Only the admin of anvil can change this.");
      if (on) return;
      const running = checked(
        "Loading the dev servers",
        await adminClient().from("dev_servers").select("project_id, owner_id").in("state", ON).returns<{ project_id: string; owner_id: string }[]>(),
      );
      const stopped = await Promise.allSettled((running ?? []).map(({ project_id, owner_id }) => stop(owner_id, project_id)));
      if (stopped.some(({ status }) => status === "rejected")) {
        throw new ServerError("It is off, but AWS did not stop every dev server. The rest stop when nobody used them for 10 minutes.");
      }
    },

    // Where its owner gets in. Null while there is nothing to open.
    async open(owner: string, project: string, to: string) {
      const row = await load(project);
      if (row?.owner_id !== owner || !row.address || !row.address_ready || !["starting", "running"].includes(row.state)) return null;
      const [expires, nonce] = [Date.now() + OPEN_WINDOW, randomBytes(16).toString("hex")];
      const signature = createHmac("sha256", openKey({ project, run: row.run })).update(openTicketText(expires, nonce)).digest("base64url");
      const place = new URL(serverPaths.open, row.address);
      place.searchParams.set("ticket", `${expires}.${nonce}.${signature}`);
      place.searchParams.set("to", to);
      return place.href;
    },

    // Who reads the repository with this token, which works while that run is on. Null for the token of anything else.
    readerOf(token: string) {
      const at = read("server", token);
      return (
        at &&
        (async () => {
          const row = await load(at.project);
          if (row?.run !== at.run || !ON.includes(row.state)) throw new RepositoryError("access_not_allowed", "A dev server reads GitHub only while it is on");
          return { reader: `dev server ${at.project}`, person: row.owner_id, repository: row.project.repository };
        })
      );
    },

    async observed(servers: ObservedServer[]) {
      checked("Recording the dev servers", await adminClient().rpc("record_dev_servers", { p_servers: servers }));
    },

    // Those that waited for the container start now.
    async built(container: BuiltContainer) {
      const waiting = checked("Recording the container", await adminClient().rpc("record_dev_container", { p_built: container })) as { project_id: string; run: number }[];
      await Promise.all(
        waiting.map(async ({ project_id: project, run }) => {
          const row = await load(project);
          if (!row) return;
          await launchOrFail({ project, run }, row, () => declaredBy(row.owner_id, row.project.repository), false).catch((error: unknown) =>
            console.error("A dev server did not start", error instanceof Error ? error.message : "unknown"),
          );
        }),
      );
    },

    async unused(containers: string[]) {
      return checked("Looking for unused containers", await adminClient().rpc("unused_dev_containers", { p_containers: containers })) as string[];
    },
  };
}

export type DevServers = ReturnType<typeof devServers>;
