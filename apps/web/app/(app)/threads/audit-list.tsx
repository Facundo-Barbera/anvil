import { Item, ItemList } from "@anvil/ui/item-list";
import { Ban, Bot, CircleCheck, KeyRound, Pencil, Play, Send, Trash2, type LucideIcon } from "lucide-react";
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
  machine_delete_requested: Trash2,
};

export function AuditList({ entries, linkThreads }: { entries: AuditEntry[]; linkThreads?: boolean }) {
  return (
    <ItemList>
      {entries.map((entry) => {
        const references = [
          entry.plan_sha256 && `Plan version ${entry.plan_version}, sha256 ${entry.plan_sha256}`,
          entry.repository && `Repository ${entry.repository}`,
          entry.write_grant_id && `Write grant ${entry.write_grant_id}`,
          entry.delegation_id && `Delegation ${entry.delegation_id}`,
        ].filter((line) => line !== null && line !== "");
        return (
          <Item key={entry.id} icon={icons[entry.action]} title={describeAudit(entry)}>
            <p className="text-sm text-muted-foreground">
              <When at={entry.occurred_at} />
              {entry.on_behalf_of && `, on behalf of ${entry.on_behalf_of}`}
              {entry.thread_id && entry.project_name && `, project ${entry.project_name}`}
              {entry.plan_sha256 &&
                entry.actor_kind === "bot" &&
                entry.actor_id === entry.thread_client_id &&
                ". The same bot created this thread"}
            </p>
            {entry.note && <p className="whitespace-pre-wrap">{entry.note}</p>}
            {linkThreads && entry.thread_id && (
              <Link href={`/threads/${encodeURIComponent(entry.thread_id)}`}>Thread {entry.thread_id}</Link>
            )}
            {entry.pull_request_url && <a href={entry.pull_request_url}>Pull request for {entry.branch}</a>}
            {references.map((line) => (
              <p key={line} className="text-xs text-muted-foreground">
                {line}
              </p>
            ))}
          </Item>
        );
      })}
    </ItemList>
  );
}
