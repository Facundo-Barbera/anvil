import Link from "next/link";
import { Icon, type IconName } from "@/app/icons";
import { describeAudit, type AuditEntry } from "@/lib/audit/log";
import styles from "./review.module.css";
import { When } from "./when";

const icons: Record<AuditEntry["action"], IconName> = {
  approved: "check",
  changes_requested: "edit",
  delegated: "bot",
  revoked: "stopped",
  write_granted: "key",
  write_revoked: "stopped",
  write_started: "running",
  write_published: "send",
};

export function AuditList({ entries, linkThreads }: { entries: AuditEntry[]; linkThreads?: boolean }) {
  return (
    <ul className={styles.list}>
      {entries.map((entry) => (
        <li key={entry.id}>
          <Icon name={icons[entry.action]} />
          <div>
            <strong>{describeAudit(entry)}</strong>
            <p className="soft">
              <When at={entry.occurred_at} />
              {entry.on_behalf_of && `, on behalf of ${entry.on_behalf_of}`}
              {entry.thread_id && entry.project_name && `, project ${entry.project_name}`}
              {entry.plan_sha256 &&
                entry.actor_kind === "bot" &&
                entry.actor_id === entry.thread_client_id &&
                ". The same bot created this thread"}
            </p>
            {entry.note && <p className={styles.text}>{entry.note}</p>}
            {linkThreads && entry.thread_id && (
              <p>
                <Link href={`/threads/${encodeURIComponent(entry.thread_id)}`}>
                  Thread {entry.thread_id}
                </Link>
              </p>
            )}
            {entry.plan_sha256 && (
              <p className={styles.hash}>
                Plan version {entry.plan_version}, sha256 {entry.plan_sha256}
              </p>
            )}
            {entry.repository && <p className={styles.hash}>Repository {entry.repository}</p>}
            {entry.pull_request_url && (
              <p>
                <a href={entry.pull_request_url} className="icon-link">
                  Pull request for {entry.branch}
                  <Icon name="forward" />
                </a>
              </p>
            )}
            {entry.write_grant_id && <p className={styles.hash}>Write grant {entry.write_grant_id}</p>}
            {entry.delegation_id && <p className={styles.hash}>Delegation {entry.delegation_id}</p>}
          </div>
        </li>
      ))}
    </ul>
  );
}
