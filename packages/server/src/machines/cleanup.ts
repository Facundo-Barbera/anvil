import "server-only";
import type { Boot, MachineChange, MachineFacts, ReviewReply, Tick } from "@anvil/protocol";
import { directAccess } from "../direct";
import { recordBuild, unusedEnvironments } from "../environments";
import type { DevServers } from "../servers";
import { adminClient } from "../supabase/admin";
import type { ThreadQueue } from "../threads/queue";

type Row = Omit<MachineFacts, "save_boot" | "may_save"> & { thread_id: string; state_version: number; may_save: boolean };

export function machineCleanup(
  queue: Pick<ThreadQueue, "recordStop" | "recordEvidence">,
  saveBoot: (threadId: string, stateVersion: number) => Boot,
  servers: Pick<DevServers, "observed" | "built" | "unused">,
) {
  async function review({ machines, ended, observed_at }: Extract<Tick, { kind: "review" }>): Promise<MachineFacts[]> {
    const { data, error } = await adminClient().rpc("review_machines", {
      p_machines: machines,
      p_observed_at: observed_at,
      p_ended: ended,
    });
    if (error) throw new Error(`Reviewing the machines failed: ${error.code}`);
    return (data as Row[]).map(({ thread_id, state_version, may_save, ...facts }) => ({
      ...facts,
      save_boot: may_save ? saveBoot(thread_id, state_version) : null,
    }));
  }

  async function record({ id, thread_id: threadId, action }: MachineChange) {
    if (action === "give_up") {
      const { error } = await adminClient().rpc("add_notice", { p_thread_id: threadId, p_kind: "save_failed" });
      if (error) throw new Error(`The notice was not stored: ${error.code}`);
    }
    // One that is destroyed can still have been on, and a message can have reached it in that moment.
    if (action === "stop" || action === "destroy") await queue.recordStop(id, threadId);
  }

  return async function tick(message: Tick) {
    if (message.kind === "review") {
      const reply: ReviewReply = { machines: await review(message), direct: message.direct ? await directAccess() : undefined };
      return reply;
    }
    if (message.kind === "environments") return unusedEnvironments(message.repositories);
    if (message.kind === "build") {
      await recordBuild(message.build);
      return { ok: true };
    }
    if (message.kind === "containers") return servers.unused(message.containers);
    if (message.kind === "servers" || message.kind === "container") {
      await (message.kind === "servers" ? servers.observed(message.servers) : servers.built(message.built));
      return { ok: true };
    }
    await Promise.all(message.losses.map(({ id, evidence }) => queue.recordEvidence(id, evidence)));
    await Promise.all(message.changes.map(record));
    return { ok: true };
  };
}
