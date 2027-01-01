import "server-only";
import { call, row } from "../database/client";
import { sql } from "../database/sql";
import type { MachinesReply, MachinesRequest } from "@anvil/protocol";
import { recordBuild } from "../environments";
import { invoker, type AwsAccess } from "../router/aws";
import type { ThreadQueue } from "../threads/queue";

const ALIVE_WITHIN = 60_000;

export class MachineRefused extends Error {}

// AWS has no room now, so the thread waits.
export class NoRoom extends Error {}

type Start = Omit<Extract<MachinesRequest, { action: "start" }>, "action" | "threadId" | "alive">;

export function machinesControl(access: AwsAccess, functionName: string, queue: Pick<ThreadQueue, "recordStop" | "recordEvidence">) {
  const invoke = invoker(access, functionName).ask;

  async function ask(request: MachinesRequest) {
    const reply = (await invoke(request)) as MachinesReply | null;
    if (!reply) throw new MachineRefused("The machines function did not answer");
    if (!reply.ok) throw reply.noRoom ? new NoRoom(reply.noRoom) : new MachineRefused(reply.message);

    if (reply.machine) {
      await call("record_machines", { p_machines: [reply.machine], p_observed_at: reply.observedAt }, "Recording the machine").catch((error) =>
        console.error("The machine was not recorded", error.message),
      );
    }
    return reply;
  }

  const isAlive = async (threadId: string) =>
    (await row("Loading the machine", sql`
      select id from machines where thread_id = ${threadId} and state in ('starting', 'running')
        and seen_at > ${new Date(Date.now() - ALIVE_WITHIN).toISOString()} limit 1`)) !== null;

  return {
    async start(threadId: string, start: Start) {
      const alive = await isAlive(threadId);
      const { outcome, machine, build } = await ask({ action: "start", threadId, alive, ...start });
      // The machine has started, whatever happens to this.
      if (build) await recordBuild(build, threadId).catch((error) => console.error("The build was not recorded", error));
      return { outcome, machine };
    },
    // How EC2 says that a machine is that starts: on or ended, or still on its way after most of a minute.
    async watch(threadId: string, machineId: string) {
      return (await ask({ action: "watch", threadId, machineId })).standing ?? null;
    },
    async stop(threadId: string, lost = false) {
      const { machine, evidence } = await ask({ action: "stop", threadId, lost });
      if (machine && evidence) await queue.recordEvidence(machine.id, evidence);
      if (machine) await queue.recordStop(machine.id, threadId);
    },
    delete: (threadId: string) => ask({ action: "delete", threadId }),
    async desktop(threadId: string) {
      const { desktop } = await ask({ action: "desktop", threadId });
      return desktop ?? null;
    },
  };
}

export type MachinesControl = ReturnType<typeof machinesControl>;
