import { CopyText } from "@anvil/ui/copy-text";
import { Item, ItemList } from "@anvil/ui/item-list";
import { Ban, Bot, CircleCheck, KeyRound, MessageSquareReply, Pencil, Play, Send, Trash2, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { describeAudit, type AuditEntry } from "@/lib/audit/log";
import { When } from "./when";

const icons: Record<AuditEntry["action"], LucideIcon> = {
  approved: CircleCheck,
  changes_requested: Pencil,
  delegated: Bot,
  revoked: Ban,
  token_issued: KeyRound,
  token_revoked: Ban,
  write_granted: KeyRound,
  write_revoked: Ban,
  write_started: Play,
  write_published: Send,
  default_branch_allowed: KeyRound,
  default_branch_blocked: Ban,
  machine_delete_requested: Trash2,
  recipe_write: Send,
  recipe_answered: MessageSquareReply,
};

export function AuditList({ entries, linkThreads }: { entries: AuditEntry[]; linkThreads?: boolean }) {
  return (
    <ItemList>
      {entries.map((entry) => {
        const references = [
          { label: `Plan version ${entry.plan_version}, sha256`, value: entry.plan_sha256 },
          { label: "Write grant", value: entry.write_grant_id },
          { label: "Delegation", value: entry.delegation_id },
        ];
        return (
          <Item key={entry.id} icon={icons[entry.action]} title={describeAudit(entry)}>
            <p className="text-sm text-muted-foreground">
              <When at={entry.occurred_at} show="clock" />
              {entry.on_behalf_of && `, on behalf of ${entry.on_behalf_of}`}
              {entry.thread_id && entry.project_name && `, project ${entry.project_name}`}
              {entry.repository && `, repository ${entry.repository}`}
              {entry.plan_sha256 &&
                entry.actor_kind === "bot" &&
                entry.actor_id === entry.thread_client_id &&
                ". The same bot created this thread"}
            </p>
            {entry.note && <p className="whitespace-pre-wrap">{entry.note}</p>}
            {linkThreads && entry.thread_id && (
              <Link href={`/threads/${encodeURIComponent(entry.thread_id)}`} className="target">Open thread</Link>
            )}
            {entry.recipe_run_id && <Link href={`/flows/${encodeURIComponent(entry.recipe_run_id)}`} className="target">Open flow</Link>}
            {entry.pull_request_url && <a href={entry.pull_request_url} className="target">Pull request for {entry.branch}</a>}
            {references.map(
              ({ label, value }) =>
                value && (
                  <p key={label} className="text-xs text-muted-foreground">
                    {label} <CopyText label={label} value={value} />
                  </p>
                ),
            )}
          </Item>
        );
      })}
    </ItemList>
  );
}
