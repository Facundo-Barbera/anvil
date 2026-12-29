import Link from "next/link";
import { Icon } from "@/app/icons";
import { Tag } from "@/app/tag";
import { AuditList } from "@/app/(app)/threads/audit-list";
import { Nav } from "@/app/(app)/threads/nav";
import styles from "@/app/(app)/threads/review.module.css";
import { When } from "@/app/(app)/threads/when";
import { listAudit } from "@/lib/audit/log";
import { delegationStatus, listDelegations, type Delegation } from "@/lib/delegation/delegations";
import { directory } from "@/lib/delegation/sources";
import { listActiveWriteGrants, listRepositoryProjects } from "@/lib/github/write-grants";
import { requireAccess } from "@/lib/session";
import { revoke } from "./actions";
import { DelegateForm } from "./delegate-form";
import { WriteAccess } from "./write-access";

const statusTags = {
  active: <Tag icon="check">Active</Tag>,
  expired: <Tag icon="queued" tone="closed">Expired</Tag>,
  revoked: <Tag icon="stopped" tone="closed">Revoked</Tag>,
};

function DelegationItem({ item }: { item: Delegation }) {
  const status = delegationStatus(item);
  return (
    <li>
      <div>
        <p>
          <strong>{item.client_name}</strong> for {item.project_name}
        </p>
        <p className="soft">
          Since <When at={item.created_at} />
          {status === "revoked" && item.revoked_at && (
            <>
              . Revoked <When at={item.revoked_at} />
            </>
          )}
          {status !== "revoked" && item.expires_at && (
            <>
              . {status === "expired" ? "Ended" : "Ends"} <When at={item.expires_at} />
            </>
          )}
          {status === "active" && !item.expires_at && ". No end date"}
        </p>
        <p className={styles.hash}>Delegation {item.id}</p>
      </div>
      {statusTags[status]}
      {status === "active" && (
        <form action={revoke}>
          <input type="hidden" name="id" value={item.id} />
          <button type="submit" aria-label={`Revoke ${item.client_name} for ${item.project_name}`}>
            <Icon name="stopped" />
            Revoke
          </button>
        </form>
      )}
    </li>
  );
}

export default async function Delegations({ searchParams }: PageProps<"/delegations">) {
  await requireAccess("passkey");
  const before = Number((await searchParams).before);
  const [items, audit, bots, projects, repositoryProjects, writeGrants] = await Promise.all([
    listDelegations(),
    listAudit({ before: Number.isSafeInteger(before) && before > 0 ? before : undefined }),
    directory.bots(),
    directory.projects(),
    listRepositoryProjects(),
    listActiveWriteGrants(),
  ]);
  const active = items.filter((item) => delegationStatus(item) === "active");
  const past = items.filter((item) => delegationStatus(item) !== "active");

  return (
    <div className={styles.wide}>
      <Nav current="/delegations" />
      <h1>Delegations</h1>
      <section className={styles.section}>
        <h2>Bots that can approve for you</h2>
        {active.length === 0 ? (
          <p className="soft">None. Only you can approve plans.</p>
        ) : (
          <ul className={styles.list}>
            {active.map((item) => (
              <DelegationItem key={item.id} item={item} />
            ))}
          </ul>
        )}
        <p className="soft">
          Revoking works from the bot&apos;s next call. It does not undo earlier approvals.
        </p>
      </section>
      <section className={styles.section}>
        <h2>Let a bot approve</h2>
        {bots.length > 0 && projects.length > 0 ? (
          <DelegateForm bots={bots} projects={projects} />
        ) : (
          <p className="soft">You need at least one bot and one project first.</p>
        )}
      </section>
      {past.length > 0 && (
        <details>
          <summary>
            <Icon name="open" />
            Past delegations ({past.length})
          </summary>
          <ul className={styles.list}>
            {past.map((item) => (
              <DelegationItem key={item.id} item={item} />
            ))}
          </ul>
        </details>
      )}
      <section className={styles.section}>
        <h2>Repository write access</h2>
        <p className="soft">
          With write access, a bot&apos;s threads can push branches and open pull requests in the project&apos;s
          repository. It is off until you turn it on. Turning it off blocks the next push. Reading does not
          need it.
        </p>
        <WriteAccess bots={bots} projects={repositoryProjects} grants={writeGrants} />
      </section>
      <section className={styles.section}>
        <h2>Audit log</h2>
        {audit.entries.length === 0 ? (
          <p className="soft">Nothing recorded yet.</p>
        ) : (
          <AuditList entries={audit.entries} linkThreads />
        )}
        {audit.next && (
          <p>
            <Link href={`/delegations?before=${audit.next}`} className="icon-link">
              Older entries
              <Icon name="forward" />
            </Link>
          </p>
        )}
      </section>
    </div>
  );
}
