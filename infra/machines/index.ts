import { machineTags, type EnvironmentBuild, type MachinesReply, type MachinesRequest, type ServersReply, type ServersRequest, type WantedTemplate } from "@anvil/protocol";
import { clean } from "./clean";
import { openDesktop } from "./desktop";
import { buildOf } from "./environments";
import { destroy, examine, forgetCleanup, hasStopped, launch, list, start, startBuilder, stop, watch, type Machine } from "./fleet";
import { saveLimit } from "./policy";
import { noRoomFor } from "./room";
import { answerServers } from "./servers";
import { readToken } from "./web";

type Done = Extract<MachinesReply, { ok: true }>;

// The thread goes on without the image, so nothing here can hold it back.
async function buildMissing(template: WantedTemplate, missing: Parameters<typeof startBuilder>[1]): Promise<EnvironmentBuild | undefined> {
  try {
    const builder = await startBuilder(template, missing);
    return builder ? buildOf(builder, "building") : undefined;
  } catch (error) {
    console.error("The image of an environment was not started", error instanceof Error ? error.name : "unknown");
    return undefined;
  }
}

async function startMachine({
  threadId,
  runsOn,
  alive,
  boot,
  rehearsedError,
  template,
  ownerId,
}: Extract<MachinesRequest, { action: "start" }>) {
  const [[machine]] = await Promise.all([list(threadId), readToken()]);
  if (!machine) {
    const launched = await launch(threadId, runsOn, boot, rehearsedError, template, ownerId);
    const build = template?.build && launched.missing ? await buildMissing(template, launched.missing) : undefined;
    return { ...done("started", launched.machine), build };
  }
  if (machine.state === "starting") return done("wait", machine);
  if (machine.state === "running" && alive) {
    await forgetCleanup(machine);
    return done("running", machine);
  }

  if (machine.state === "running") await stop(machine);
  if (machine.state !== "stopped" && !(await hasStopped(machine.id))) {
    return done("wait", { ...machine, state: "stopping" });
  }
  await forgetCleanup(machine);
  await start(machine.id, boot, rehearsedError);
  return done("started", { ...machine, state: "starting", started_at: new Date().toISOString() });
}

async function stopMachine({ threadId, lost }: Extract<MachinesRequest, { action: "stop" }>): Promise<MachinesReply> {
  const [machine] = await list(threadId);
  if (!machine) return done("none", null);
  const evidence = lost ? await examine(machine.id) : undefined;
  if (machine.state === "stopping" || machine.state === "stopped") return { ...done("stopped", machine), evidence };
  await stop(machine);
  return { ...done("stopped", { ...machine, state: "stopping" }), evidence };
}

async function deleteMachine(threadId: string): Promise<MachinesReply> {
  const [machine] = await list(threadId);
  if (!machine) return done("none", null);
  if (machine.state !== "stopped" || Number(machine.tags[machineTags.saveAttempts] ?? 0) < saveLimit) {
    return { ok: false, noRoom: null, message: `Only a stopped machine whose saves failed ${saveLimit} times can be deleted` };
  }
  await destroy(machine.id);
  return done("deleted", null);
}

async function showDesktop(threadId: string): Promise<MachinesReply> {
  const [machine] = await list(threadId);
  if (!machine) return done("none", null);
  if (machine.state !== "running") return done("wait", machine);
  const desktop = await openDesktop(machine.id);
  return desktop ? { ...done("running", machine), desktop } : done("wait", machine);
}

const watchMachine = async (id: string): Promise<MachinesReply> => ({ ...done("wait", null), standing: await watch(id) });

function answer(request: Exclude<MachinesRequest, { action: "clean" }>) {
  switch (request.action) {
    case "start":
      return startMachine(request);
    case "stop":
      return stopMachine(request);
    case "delete":
      return deleteMachine(request.threadId);
    case "desktop":
      return showDesktop(request.threadId);
    case "watch":
      return watchMachine(request.machineId);
  }
}

function done(outcome: Done["outcome"], machine: Machine | null): Done {
  if (!machine) return { ok: true, outcome, machine, observedAt: new Date().toISOString() };
  const { id, thread_id, runs_on, state, started_at, reason, no_room } = machine;
  return {
    ok: true,
    outcome,
    machine: { id, thread_id, runs_on, state, started_at, reason, no_room },
    observedAt: new Date().toISOString(),
  };
}

export async function handler(request: MachinesRequest | ServersRequest): Promise<MachinesReply | ServersReply | void> {
  if (request.action === "clean") return clean();
  if (request.action === "start-server" || request.action === "route-server" || request.action === "stop-server" || request.action === "watch-server") return answerServers(request);
  try {
    return await answer(request);
  } catch (error) {
    const name = error instanceof Error ? error.name : "unknown";
    console.error(JSON.stringify({ action: request.action, thread: request.threadId, error: name }));
    return {
      ok: false,
      message: `AWS refused to ${request.action} the machine: ${name}`,
      noRoom: request.action === "start" ? noRoomFor(error) : null,
    };
  }
}
