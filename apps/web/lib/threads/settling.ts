import "server-only";
import type { RepositoryAccess } from "@/lib/github/service";
import { adminClient } from "@/lib/supabase/admin";

// GitHub is asked about each open change this often.
const LOOK_AGAIN = 5 * 60_000;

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

async function lookForLandings(repositories: RepositoryAccess) {
  const { data, error } = await adminClient()
    .from("threads")
    .select("id, owner_id, state_version, updated_at, repository, landing_checked_at, delivered:outputs->delivery")
    .eq("state", "done")
    .eq("outputs->delivery->>status", "published")
    .is("settled_at", null)
    .is("landed_at", null)
    .is("pinned_at", null)
    .is("recipe_run_id", null)
    .not("repository", "is", null)
    .or(`landing_checked_at.is.null,landing_checked_at.lt."${new Date(Date.now() - LOOK_AGAIN).toISOString()}"`)
    .returns<Delivered[]>();
  if (error) throw new Error(`Loading the changes to look for failed: ${error.code}`);
  await Promise.all(
    [...Map.groupBy(data, ({ owner_id, repository }) => `${owner_id} ${repository}`).values()].map(async (threads) => {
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

// Runs every minute, also when nobody has anvil open.
export async function settleThreads(repositories: RepositoryAccess | null) {
  if (repositories) await lookForLandings(repositories);
  await call("settle_by_rules");
}

export const settleAfterDays = (ownerId: string): Promise<number | null> => call("settle_after_days", { p_owner_id: ownerId });

export async function setSettleAfterDays(ownerId: string, days: number | null) {
  const { error } = await adminClient().from("account_settings").upsert({ owner_id: ownerId, settle_after_days: days });
  if (error) throw new Error(`Saving the days failed: ${error.code}`);
}
