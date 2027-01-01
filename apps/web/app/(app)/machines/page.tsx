import type { Metadata } from "next";
import { monthOf } from "@/lib/machines/month";
import { machineReport, machineView } from "@/lib/machines/report";
import { requireAccess } from "@/lib/session";
import { Machines } from "./machines";

export const metadata: Metadata = { title: "Machines - anvil" };

export default async function MachinesPage() {
  const owner = await requireAccess("passkey");
  const view = machineView.parse({ size: 25 });
  const initial = await machineReport((_, args) => monthOf(owner.id, args), view);
  if (!initial) throw new Error("Machines could not be loaded: no answer");
  return <Machines initial={initial} first={{ ...view, month: initial.month }} />;
}
