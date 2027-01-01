import type { Metadata } from "next";
import { machineReport, machineView } from "@/lib/machines/report";
import { requireAccess } from "@/lib/session";
import { serverClient } from "@/lib/supabase/server";
import { Machines } from "./machines";

export const metadata: Metadata = { title: "Machines - anvil" };

export default async function MachinesPage() {
  await requireAccess("passkey");
  const view = machineView.parse({ size: 25 });
  const database = await serverClient();
  const initial = await machineReport(async (name, args) => {
    const { data, error } = await database.rpc(name, args);
    if (error) throw new Error(`Machines could not be loaded: ${error.code}`);
    return data;
  }, view);
  if (!initial) throw new Error("Machines could not be loaded: no answer");
  return <Machines initial={initial} first={{ ...view, month: initial.month }} />;
}
