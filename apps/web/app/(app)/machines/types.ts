import type { listMachines } from "@/lib/machines/owner";

export type Snapshot = Awaited<ReturnType<typeof listMachines>>;
export type Machine = Snapshot["machines"][number] & { can_delete?: boolean };

export type MachineAction =
  | { action: "stop" | "delete"; thread_id: string }
  | { action: "desktop"; thread_id: string; open: boolean }
  | { action: "dismiss"; notice_id: number };

export const isOn = ({ state }: Machine) => state === "starting" || state === "running";
