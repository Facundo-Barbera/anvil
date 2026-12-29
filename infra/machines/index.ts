import { machineTags, type MachinesReply, type MachinesRequest } from "@anvil/protocol";
import { clean } from "./clean";
import { openDesktop } from "./desktop";
import { destroy, forgetCleanup, hasStopped, launch, list, start, stop, type Machine } from "./fleet";
import { saveLimit } from "./policy";
import { readToken } from "./web";

type Done = Extract<MachinesReply, { ok: true }>;

async function startMachine({ threadId, runsOn, alive, boot }: Extract<MachinesRequest, { action: "start" }>) {
  const [[machine]] = await Promise.all([list(threadId), readToken()]);
  if (!machine) return done("started", await launch(threadId, runsOn, boot));
  if (machine.state === "starting") return done("wait", machine);
  if (machine.state === "running" && alive) {
    await forgetCleanup(machine);
    return done("running", machine);
  }

  if (machine.state === "running") await stop(machine.id);
  if (machine.state !== "stopped" && !(await hasStopped(machine.id))) {
    return done("wait", { ...machine, state: "stopping" });
  }
  await forgetCleanup(machine);
  await start(machine.id, boot);
  return done("started", { ...machine, state: "starting", started_at: new Date().toISOString() });
}

async function stopMachine(threadId: string) {
  const [machine] = await list(threadId);
  if (!machine) return done("none", null);
  if (machine.state === "stopping" || machine.state === "stopped") return done("stopped", machine);
  await stop(machine.id);
  return done("stopped", { ...machine, state: "stopping" });
}

async function deleteMachine(threadId: string): Promise<MachinesReply> {
  const [machine] = await list(threadId);
  if (!machine) return done("none", null);
  if (machine.state !== "stopped" || Number(machine.tags[machineTags.saveAttempts] ?? 0) < saveLimit) {
    return { ok: false, message: `Only a stopped machine whose saves failed ${saveLimit} times can be deleted` };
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

const byThread = { stop: stopMachine, delete: deleteMachine, desktop: showDesktop };

function done(outcome: Done["outcome"], machine: Machine | null): Done {
  if (!machine) return { ok: true, outcome, machine, observedAt: new Date().toISOString() };
  const { id, thread_id, runs_on, state, started_at } = machine;
  return {
    ok: true,
    outcome,
    machine: { id, thread_id, runs_on, state, started_at },
    observedAt: new Date().toISOString(),
  };
}

export async function handler(request: MachinesRequest): Promise<MachinesReply | void> {
  if (request.action === "clean") return clean();
  try {
    return request.action === "start" ? await startMachine(request) : await byThread[request.action](request.threadId);
  } catch (error) {
    const name = error instanceof Error ? error.name : "unknown";
    console.error(JSON.stringify({ action: request.action, thread: request.threadId, error: name }));
    return { ok: false, message: `AWS refused to ${request.action} the machine: ${name}` };
  }
}
