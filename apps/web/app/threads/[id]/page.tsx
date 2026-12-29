import { createHash } from "node:crypto";
import Link from "next/link";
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

export default async function Thread({ params, searchParams }: PageProps<"/threads/[id]">) {
  await requireAccess("passkey");
  const id = decodeURIComponent((await params).id);
  const thread = await threads.get(id);
  if (!thread) notFound();

  const requested = (await searchParams).plan;
  const version = requested === undefined ? undefined : Number(requested);
  const validVersion = version === undefined || (Number.isInteger(version) && version > 0 && version < 2 ** 31);
  const [plan, versions, audit] = await Promise.all([
    validVersion ? threads.plan(id, version) : null,
    threads.planVersions(id),
    listAudit({ threadId: id }),
  ]);
  const latest = versions[0]?.version;
  const intact =
    plan !== null && createHash("sha256").update(plan.html, "utf8").digest("hex") === plan.sha256;
  const awaitingApproval = thread.state === "waiting" && thread.waitingFor === "approval";
  const reviewable = awaitingApproval && intact && plan.version === latest;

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
      {versions.length > 0 && (
        <nav className={styles.section} aria-label="Plan versions">
          <h2>Plan versions</h2>
          <ul className={styles.versions}>
            {versions.map((item) => (
              <li key={item.version}>
                <Link
                  href={`/threads/${encodeURIComponent(id)}?plan=${item.version}`}
                  aria-current={item.version === plan?.version ? "page" : undefined}
                >
                  Version {item.version}
                  {item.version === latest && " (latest)"}
                </Link>
                <span className="soft">
                  by {item.createdByName}, <When at={item.createdAt} />
                </span>
              </li>
            ))}
          </ul>
        </nav>
      )}
      {!plan && requested !== undefined && (
        <Notice kind="error">This thread does not have that plan version.</Notice>
      )}
      {plan && plan.version !== latest && (
        <Notice kind="info">
          This is an older version. Only the latest one can be approved or sent back.
        </Notice>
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
        key={plan?.version}
        threadId={id}
        open={reviewable}
        plan={plan && { version: plan.version, sha256: plan.sha256, sections: plan.sections }}
      />
      {audit.entries.length > 0 && (
        <section className={styles.section}>
          <h2>Decisions and pushes</h2>
          <AuditList entries={audit.entries} />
        </section>
      )}
    </div>
  );
}
