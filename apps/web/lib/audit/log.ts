import "server-only";
import type { Owner } from "@/lib/session";
import { adminClient } from "@anvil/server/supabase/admin";
import { botLabel } from "@anvil/server/tokens/bot-name";

type TokenAction = "token_issued" | "token_revoked";
type WriteAction =
  | "write_granted"
  | "write_revoked"
  | "write_started"
  | "write_published"
  | "default_branch_allowed"
  | "default_branch_blocked"
  | "recipe_write"
  | "recipe_answered";

export type AuditEntry = {
  id: number;
  occurred_at: string;
  action: "approved" | "changes_requested" | "delegated" | "revoked" | "machine_delete_requested" | TokenAction | WriteAction;
  actor_kind: "owner" | "bot";
  actor_id: string;
  actor_name: string;
  // False for what another person did to a repository that both use.
  mine: boolean;
  on_behalf_of: string | null;
  delegation_id: string | null;
  project_name: string | null;
  client_name: string | null;
  thread_id: string | null;
  thread_client_id: string | null;
  recipe_run_id: string | null;
  plan_version: number | null;
  plan_sha256: string | null;
  note: string | null;
  write_grant_id: string | null;
  repository: string | null;
  branch: string | null;
  pull_request_url: string | null;
};

const AUDIT_PAGE = 50;

export async function listAudit(owner: Pick<Owner, "id" | "email">, filter: { threadId?: string; before?: number } = {}) {
  let query = adminClient()
    .from("audit_log")
    .select(
      "id, occurred_at, action, actor_kind, actor_id, actor_name, on_behalf_of, delegation_id, project_name, client_name, thread_id, thread_client_id, recipe_run_id, plan_version, plan_sha256, note, write_grant_id, repository, branch, pull_request_url",
    )
    .eq("owner_id", owner.id)
    .order("id", { ascending: false })
    .limit(AUDIT_PAGE + 1);
  if (filter.threadId) query = query.eq("thread_id", filter.threadId);
  if (filter.before) query = query.lt("id", filter.before);

  const { data, error } = await query.returns<Omit<AuditEntry, "mine">[]>();
  if (error) throw new Error(`The audit log could not be loaded: ${error.code}`);

  const entries = data.slice(0, AUDIT_PAGE).map((entry) => ({ ...entry, mine: entry.actor_kind === "bot" || entry.actor_id === owner.email }));
  return { entries, next: data.length > AUDIT_PAGE ? entries[entries.length - 1].id : null };
}

function who({ actor_kind, actor_name, mine }: AuditEntry) {
  if (actor_kind === "bot") return botLabel(actor_name);
  return mine ? "You" : actor_name;
}
const behalf = ({ actor_kind }: AuditEntry) => (actor_kind === "bot" ? " on your behalf" : "");

export function describeAudit(entry: AuditEntry): string {
  const project = entry.project_name ?? "no project";
  const client = botLabel(entry.client_name ?? "an unknown bot");
  switch (entry.action) {
    case "approved":
      return entry.actor_kind === "bot"
        ? `${botLabel(entry.actor_name)} approved on your behalf`
        : "You approved";
    case "changes_requested":
      return entry.actor_kind === "bot"
        ? `${botLabel(entry.actor_name)} requested changes on your behalf`
        : "You requested changes";
    case "delegated":
      return `You let ${client} approve for ${project}`;
    case "revoked":
      return `You revoked ${client} for ${project}`;
    case "token_issued":
      return `${who(entry)} issued a token for ${client}${behalf(entry)}`;
    case "token_revoked":
      return `${who(entry)} revoked ${entry.note ? "a" : "the"} token of ${client}${behalf(entry)}`;
    case "write_granted":
      return `${who(entry)} turned on write access for ${client} on ${project}${behalf(entry)}`;
    case "write_revoked":
      return `You turned off write access for ${client} on ${project}`;
    case "default_branch_allowed":
      return `${who(entry)} let threads push straight to main in ${project}, for everybody who works on it`;
    case "default_branch_blocked":
      return `${who(entry)} stopped threads from pushing straight to main in ${project}, for everybody who works on it`;
    case "machine_delete_requested":
      return "You asked to delete the machine and its disk, with work that was not saved";
    case "recipe_write":
      return `${entry.actor_kind === "bot" ? `A flow of ${botLabel(entry.actor_name)}` : "Your flow"} changed the repository`;
    case "recipe_answered":
      return entry.actor_kind === "bot" ? `${botLabel(entry.actor_name)} answered a flow on your behalf` : "You answered a flow";
    case "write_started":
      return `${who(entry)} started a push to branch ${entry.branch}`;
    case "write_published":
      return `${who(entry)} pushed branch ${entry.branch}${entry.pull_request_url ? " and opened a pull request" : ""}`;
  }
}
