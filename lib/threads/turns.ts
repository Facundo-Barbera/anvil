import "server-only";
import type { ThreadTurns } from "@/lib/contracts/pr10";
import type { ThreadQueue } from "@/lib/contracts/pr9";
import { adminClient } from "@/lib/supabase/admin";

type TurnRow = { turn_id: string; started_at: string; ended_at: string | null };

export function threadTurns(queue: Pick<ThreadQueue, "fail">): ThreadTurns {
  async function load(threadId: string) {
    const { data, error } = await adminClient().rpc("thread_turns", { p_thread_id: threadId });
    if (error) throw new Error(`Loading the turns failed: ${error.code}`);
    return (data as TurnRow[]).map(({ turn_id, started_at, ended_at }) => ({
      turnId: turn_id,
      startedAt: new Date(started_at),
      endedAt: ended_at === null ? null : new Date(ended_at),
    }));
  }

  return {
    async current(threadId) {
      return (await load(threadId)).at(-1) ?? null;
    },

    async runningMs(threadId) {
      const now = Date.now();
      return (await load(threadId)).reduce(
        (total, { startedAt, endedAt }) =>
          total + Math.max(0, (endedAt?.getTime() ?? now) - startedAt.getTime()),
        0,
      );
    },

    async timeLimitReached(threadId, turnId) {
      await queue.fail(threadId, Number(turnId), {
        code: "time_limit",
        message: "The thread reached its time limit",
      });
    },
  };
}
