import type { MachinesReply, MachinesRequest } from "@anvil/protocol";
import { clean } from "./clean";
import { forgetCleanup, launch, list, start, stop, type Machine } from "./fleet";
import { readToken } from "./web";

type Outcome = Extract<MachinesReply, { ok: true }>["outcome"];

async function startMachine({ threadId, runsOn, alive, boot }: Extract<MachinesRequest, { action: "start" }>) {
  const [[machine]] = await Promise.all([list(threadId), readToken()]);
  if (!machine) return done("started", await launch(threadId, runsOn, boot));
  if (machine.state === "starting" || machine.state === "stopping") return done("wait", machine);

  if (machine.state === "running" && !alive) {
    await stop(machine.id);
    return done("wait", { ...machine, state: "stopping" });
  }
  await forgetCleanup(machine.id);
  if (machine.state === "running") return done("running", machine);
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

function done(outcome: Outcome, machine: Machine | null): MachinesReply {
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
    return request.action === "start" ? await startMachine(request) : await stopMachine(request.threadId);
  } catch (error) {
    const name = error instanceof Error ? error.name : "unknown";
    console.error(JSON.stringify({ action: request.action, thread: request.threadId, error: name }));
    return { ok: false, message: `AWS refused to ${request.action} the machine: ${name}` };
  }
}
