export type ThreadChange = {
  owner_bot_id: string | null;
  changed_thread_id: string;
  title: string | null;
  new_state: "queued" | "running" | "waiting" | "done" | "failed" | "canceled";
  new_waiting_for: "approval" | "reply" | null;
  new_state_version: number;
  bot_may_approve?: boolean;
  canceled_by_owner_bot?: boolean;
};

export type ThreadStatus = {
  thread_id: string;
  state: ThreadChange["new_state"];
  state_version: number;
  waiting_for: ThreadChange["new_waiting_for"];
  next_action: { tool: string; args: Record<string, unknown> } | null;
};
