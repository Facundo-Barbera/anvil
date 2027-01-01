import "server-only";
import { adminClient } from "@anvil/server/supabase/admin";
import { COST_COLUMNS, totalCost, type CostRow } from "./cost";

export async function threadCosts(threadIds: string[]) {
  const { data, error } = await adminClient()
    .from("machines")
    .select(`thread_id, ${COST_COLUMNS}`)
    .in("thread_id", threadIds)
    .returns<(CostRow & { thread_id: string })[]>();
  if (error) throw new Error(`The cost could not be loaded: ${error.code}`);
  return (threadId: string) => totalCost(data.filter((row) => row.thread_id === threadId));
}
