import type { Metadata } from "next";
import { directory } from "@/lib/delegation/sources";
import { listMachines } from "@/lib/machines/owner";
import { requireAccess } from "@/lib/session";
import { Machines } from "./machines";

export const metadata: Metadata = { title: "Machines and cost - anvil" };

async function load() {
  const [projects, initial] = await Promise.all([directory.projects(), listMachines()]);
  return { projects, initial, loadedAt: Date.now() };
}

export default async function MachinesPage() {
  await requireAccess("passkey");
  return <Machines {...await load()} />;
}
