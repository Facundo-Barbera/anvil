import { defaultChoice, readChoice, type Agent } from "@anvil/protocol";
import { shortTitle } from "@/lib/threads/title";
import type { ThreadView } from "./[id]/load";
import { outgoing, type Written } from "./thread-composer";

export type Starting = Omit<Written, "files"> & {
  files: { name: string; type: string }[];
  projectId: string | null;
  projectName: string | null;
  planFirst: boolean;
  agent: Agent;
  claudeAccountId?: string;
};

// What there is to see of a thread that was sent and that anvil did not store yet. No turn has the version 0.
export function viewOf(id: string, { message, model, effort, fast, agent, agent_model, files, projectId, projectName }: Starting): ThreadView {
  const opening = message.split("\n")[0].slice(0, 80);
  const now = new Date().toISOString();
  return {
    mark: null,
    pace: null,
    thread: {
      id,
      title: shortTitle(opening),
      opening,
      state: "queued",
      noRoom: null,
      outOfLimit: null,
      stopped: false,
      waitingFor: null,
      projectId,
      projectName,
      version: 0,
      place: "current",
      runId: null,
      unread: false,
      pinned: false,
      settledAt: null,
      settledBecause: null,
      snoozedUntil: null,
      lastAt: now,
      createdByName: "you",
      updatedAt: now,
      latestPlan: null,
      planApproved: false,
      notPushed: false,
      conflict: null,
      turns: [],
      silentMs: null,
      startSeconds: null,
      longTask: false,
      prompt: message,
      runsOn: null,
      claude: null,
      repository: null,
      access: "none",
      delivery: null,
      agent,
      agentModel: agent_model ?? null,
      choice: readChoice({ model, effort, fast }) ?? defaultChoice,
      used: [],
      state_version: 0,
      latest_plan_sha256: null,
      failure: null,
      losses: [],
      pushed: null,
      history: [],
      sent: [],
    },
    cost: 0,
    files: [],
    pushes: [],
    messages: [outgoing(id, { message, files })],
    sent: [],
    accounts: [],
    models: [],
  };
}
