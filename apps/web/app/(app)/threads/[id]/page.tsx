import Link from "next/link";
import { notFound } from "next/navigation";
import { Notice } from "@/app/notice";
import { listAudit } from "@/lib/audit/log";
import { threads } from "@/lib/delegation/sources";
import { requireAccess } from "@/lib/session";
import { AuditList } from "../audit-list";
import styles from "../review.module.css";
import { StateLabel } from "../state-label";
import { When } from "../when";

export default async function Thread({ params }: PageProps<"/threads/[id]">) {
  await requireAccess("passkey");
  const id = decodeURIComponent((await params).id);
  const thread = await threads.get(id);
  if (!thread) notFound();

  const [versions, audit] = await Promise.all([threads.planVersions(id), listAudit({ threadId: id })]);

  return (
    <div className={styles.wide}>
      <h1>{thread.title}</h1>
      <div className={styles.section}>
        <p>
          <StateLabel thread={thread} />
        </p>
        <p className="soft">
          {thread.projectName ?? "No project"}, created by {thread.createdByName}, updated{" "}
          <When at={thread.updatedAt} />
        </p>
        {thread.failure && <Notice kind="error">{thread.failure}</Notice>}
      </div>
      <section className={styles.section}>
        <h2>Prompt</h2>
        <p className={`${styles.text} panel`}>{thread.prompt}</p>
      </section>
      {thread.question && (
        <section className={styles.section}>
          <h2>Question</h2>
          <p className={`${styles.text} panel`}>{thread.question}</p>
        </section>
      )}
      {thread.response && (
        <section className={styles.section}>
          <h2>Response</h2>
          <p className={`${styles.text} panel`}>{thread.response}</p>
        </section>
      )}
      {versions.length > 0 && (
        <section className={styles.section}>
          <h2>Plan</h2>
          <p>
            {thread.waitingFor === "approval" ? (
              <Link href={`/approvals/${id}`}>Review version {versions[0].version}</Link>
            ) : (
              <Link href={`/plans/${id}`}>Open version {versions[0].version}</Link>
            )}
          </p>
        </section>
      )}
      {audit.entries.length > 0 && (
        <section className={styles.section}>
          <h2>Decisions and pushes</h2>
          <AuditList entries={audit.entries} />
        </section>
      )}
    </div>
  );
}
