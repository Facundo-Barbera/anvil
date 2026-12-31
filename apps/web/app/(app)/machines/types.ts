import type { Machine, MachineView } from "@/lib/machines/report";

export type { Machine, MachineView, Snapshot, Use } from "@/lib/machines/report";

// Where the filters of the table point.
export type Filter = Partial<Pick<MachineView, "by" | "state" | "account">>;

export type MachineAction =
  | { action: "stop" | "delete"; thread_id: string }
  | { action: "desktop"; thread_id: string; open: boolean };

export const isOn = ({ state }: Machine) => state === "starting" || state === "running";
