import "server-only";
import type { Tick } from "@anvil/protocol";
import { adminClient } from "@/lib/supabase/admin";

// A read that failed leaves the figures of the last one that worked.
export async function storeBill({ read_at, bills, error: problem }: Extract<Tick, { kind: "bill" }>) {
  const rows: { month: string; read_at?: string; error: string | null }[] = problem
    ? [{ month: `${read_at.slice(0, 7)}-01`, error: problem }]
    : bills.map((bill) => ({ ...bill, read_at, error: null }));
  if (!rows.length) return;
  const { error } = await adminClient().from("aws_bills").upsert(rows);
  if (error) throw new Error(`The bill was not stored: ${error.code}`);
}
