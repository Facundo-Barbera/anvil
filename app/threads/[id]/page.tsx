import { createHash } from "node:crypto";
import { notFound } from "next/navigation";
import { Notice } from "@/app/notice";
import { listAudit } from "@/lib/audit/log";
import { threads } from "@/lib/delegation/sources";
import { requireAccess } from "@/lib/session";
import { AuditList } from "../audit-list";
import { Nav } from "../nav";
import styles from "../review.module.css";
import { StateLabel } from "../state-label";
import { When } from "../when";
import { ReviewForm } from "./review-form";

export default async function Thread({ params }: PageProps<"/threads/[id]">) {
  await requireAccess("passkey");
  const id = decodeURIComponent((await params).id);
  const thread = await threads.get(id);
  if (!thread) notFound();

  const [plan, audit] = await Promise.all([threads.latestPlan(id), listAudit({ threadId: id })]);
  const intact =
    plan !== null && createHash("sha256").update(plan.html, "utf8").digest("hex") === plan.sha256;
  const reviewable = thread.state === "waiting" && thread.waitingFor === "approval" && intact;

  return (
    <div className={styles.wide}>
      <Nav current="/threads" inside />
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
      {plan && (
        <section className={styles.section}>
          <h2>Plan, version {plan.version}</h2>
          <p className={styles.hash}>sha256 {plan.sha256}</p>
          {intact ? (
            <iframe
              className={styles.plan}
              title={`Plan version ${plan.version}`}
              sandbox=""
              referrerPolicy="no-referrer"
              srcDoc={plan.html}
            />
          ) : (
            <Notice kind="error">
              The stored plan does not match its hash, so it is not shown and cannot be approved.
            </Notice>
          )}
        </section>
      )}
      <ReviewForm
        threadId={id}
        open={reviewable}
        plan={plan && { version: plan.version, sha256: plan.sha256, sections: plan.sections }}
      />
      {audit.entries.length > 0 && (
        <section className={styles.section}>
          <h2>Decisions</h2>
          <AuditList entries={audit.entries} />
        </section>
      )}
    </div>
  );
}
