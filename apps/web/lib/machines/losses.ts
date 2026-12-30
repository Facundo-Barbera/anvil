import type { LossEvidence, Vitals } from "@anvil/protocol";

export const LOSS_COLUMNS =
  "state_version, lost_at, step, step_kind, vitals, vitals_at, ec2_state, ec2_reason, host_check, system_check, console, journal, journal_ended_at, cause:loss_cause";

export type Loss = Pick<LossEvidence, "host_check" | "system_check" | "console"> & {
  state_version: number;
  lost_at: string;
  step: number;
  step_kind: string;
  // The machine of an earlier worker only told its free memory.
  vitals: Partial<Vitals> | null;
  vitals_at: string | null;
  ec2_state: string | null;
  ec2_reason: string | null;
  journal: string | null;
  journal_ended_at: string | null;
  cause: string;
};
