import type { Metadata } from "next";
import { listMachines } from "@/lib/machines/owner";
import { requireAccess } from "@/lib/session";
import { Machines } from "./machines";

export const metadata: Metadata = { title: "Machines - anvil" };

async function load(ownerId: string) {
  return { initial: await listMachines(ownerId), loadedAt: Date.now() };
}

export default async function MachinesPage() {
  const { id } = await requireAccess("passkey");
  return <Machines {...await load(id)} />;
}
