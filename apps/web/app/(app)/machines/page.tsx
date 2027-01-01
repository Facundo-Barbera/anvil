import type { Metadata } from "next";
import { machineReport, machineView } from "@/lib/machines/report";
import { requireAccess } from "@/lib/session";
import { Machines } from "./machines";

export const metadata: Metadata = { title: "Machines - anvil" };

export default async function MachinesPage() {
  const owner = await requireAccess("passkey");
  const view = machineView.parse({ size: 25 });
  const initial = await machineReport(owner.id, view);
  return <Machines initial={initial} first={{ ...view, month: initial.month }} />;
}
