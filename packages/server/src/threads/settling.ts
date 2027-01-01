import "server-only";
import type { RepositoryAccess } from "../github/service";
import { adminClient } from "../supabase/admin";

type Delivered = {
  id: string;
  owner_id: string;
  state_version: number;
  updated_at: string;
  repository: string;
  landing_checked_at: string | null;
  delivered: { branch: string; commit: string };
};

async function call(name: string, args: Record<string, unknown> = {}) {
  const { data, error } = await adminClient().rpc(name, args);
  if (error) throw new Error(`${name} failed: ${error.code}`);
  return data;
}

// The database says which changes may have landed by now, and settles the threads whose change did.
export async function lookForLandings(repositories: RepositoryAccess | null) {
  if (!repositories) return;
  const { data, error } = await adminClient()
    .rpc("landings_due")
    .select("id, owner_id, state_version, updated_at, repository, landing_checked_at, delivered:outputs->delivery");
  if (error) throw new Error(`Loading the changes to look for failed: ${error.code}`);
  await Promise.all(
    [...Map.groupBy(data as unknown as Delivered[], ({ owner_id, repository }) => `${owner_id} ${repository}`).values()].map(async (threads) => {
      const { owner_id, repository } = threads[0];
      try {
        const landings = await repositories.landings(owner_id, repository, threads.map(({ delivered, updated_at }) => ({ ...delivered, endedAt: updated_at })));
        await Promise.all(
          threads.map(({ id, state_version, updated_at, landing_checked_at }, index) => {
            const landing = landings[index];
            // Seen there at the first look means that it was there when the turn ended.
            const at = landing === "before" ? (landing_checked_at ? new Date().toISOString() : updated_at) : landing;
            return call("record_landing", { p_thread_id: id, p_state_version: state_version, p_landed_at: at });
          }),
        );
      } catch (error) {
        console.error("The changes of a repository could not be followed", error instanceof Error ? error.message : "unknown");
      }
    }),
  );
}

export const settleAfterDays = (ownerId: string): Promise<number | null> => call("settle_after_days", { p_owner_id: ownerId });

export async function setSettleAfterDays(ownerId: string, days: number | null) {
  const { error } = await adminClient().from("account_settings").upsert({ owner_id: ownerId, settle_after_days: days });
  if (error) throw new Error(`Saving the days failed: ${error.code}`);
}
