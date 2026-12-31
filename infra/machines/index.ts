import { machineTags, type MachinesReply, type MachinesRequest } from "@anvil/protocol";
import { readBill } from "./bill";
import { clean } from "./clean";
import { openDesktop } from "./desktop";
import { destroy, examine, forgetCleanup, hasStopped, launch, list, start, stop, type Machine } from "./fleet";
import { saveLimit } from "./policy";
import { noRoomFor } from "./room";
import { readToken } from "./web";

type Done = Extract<MachinesReply, { ok: true }>;

async function startMachine({
  threadId,
  runsOn,
  alive,
  boot,
  rehearsedError,
}: Extract<MachinesRequest, { action: "start" }>) {
  const [[machine]] = await Promise.all([list(threadId), readToken()]);
  if (!machine) return done("started", await launch(threadId, runsOn, boot, rehearsedError));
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

function answer(request: Exclude<MachinesRequest, { action: "clean" | "bill" }>) {
  switch (request.action) {
    case "start":
      return startMachine(request);
    case "stop":
      return stopMachine(request);
    case "delete":
      return deleteMachine(request.threadId);
    case "desktop":
      return showDesktop(request.threadId);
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

export async function handler(request: MachinesRequest): Promise<MachinesReply | void> {
  if (request.action === "clean") return clean();
  if (request.action === "bill") return readBill();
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
