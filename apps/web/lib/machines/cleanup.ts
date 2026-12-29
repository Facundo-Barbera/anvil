import "server-only";
import type { Boot, MachineChange, MachineFacts, ObservedMachine, Tick } from "@anvil/protocol";
import { adminClient } from "@/lib/supabase/admin";
import type { ThreadQueue } from "@/lib/threads/queue";

type Row = Omit<MachineFacts, "save_boot"> & { thread_id: string; state_version: number; may_save: boolean };

export function machineCleanup(
  queue: Pick<ThreadQueue, "current" | "fail">,
  saveBoot: (threadId: string, stateVersion: number) => Boot,
) {
  async function review(machines: ObservedMachine[], observedAt: string): Promise<MachineFacts[]> {
    const { data, error } = await adminClient().rpc("review_machines", {
      p_machines: machines,
      p_observed_at: observedAt,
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
    if (action === "stop") {
      const admin = adminClient();
      const { data, error } = await admin.from("machines").select("id, thread_id, runs_on, started_at").eq("id", id);
      if (error) throw new Error(`Loading the machine failed: ${error.code}`);
      const recorded = await admin.rpc("record_machines", {
        p_machines: data.map((machine) => ({ ...machine, state: "stopping" })),
        p_observed_at: new Date().toISOString(),
      });
      if (recorded.error) throw new Error(`Recording the stop failed: ${recorded.error.code}`);
      const thread = await queue.current(threadId);
      if (thread?.state === "running") {
        await queue.fail(threadId, thread.stateVersion, {
          code: "agent_error",
          message: "The machine was being stopped when this message arrived. Send it again.",
        });
      }
    }
  }

  return async function tick(message: Tick) {
    if (message.kind === "review") return { machines: await review(message.machines, message.observed_at) };
    await Promise.all(message.changes.map(record));
    return { ok: true };
  };
}
