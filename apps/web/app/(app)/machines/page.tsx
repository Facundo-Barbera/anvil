import type { Metadata } from "next";
import { listMachines } from "@/lib/machines/owner";
import { requireAccess } from "@/lib/session";
import { Machines } from "./machines";

export const metadata: Metadata = { title: "Machines and cost - anvil" };

async function load() {
  return { initial: await listMachines(), loadedAt: Date.now() };
}

export default async function MachinesPage() {
  await requireAccess("passkey");
  return <Machines {...await load()} />;
}
