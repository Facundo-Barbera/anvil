import Link from "next/link";
import type { ThreadSummary } from "@/lib/contracts/pr7";
import { threads } from "@/lib/delegation/sources";
import { requireAccess } from "@/lib/session";
import { Nav } from "./nav";
import styles from "./review.module.css";
import { StateLabel } from "./state-label";
import { When } from "./when";

function ThreadList({ items }: { items: ThreadSummary[] }) {
  return (
    <ul className={styles.list}>
      {items.map((thread) => (
        <li key={thread.id}>
          <div>
            <Link href={`/threads/${encodeURIComponent(thread.id)}`}>{thread.title}</Link>
            <p className="soft">
              {thread.projectName ?? "No project"}, created by {thread.createdByName}, updated{" "}
              <When at={thread.updatedAt} />
            </p>
          </div>
          <StateLabel thread={thread} />
        </li>
      ))}
    </ul>
  );
}

export default async function Threads() {
  await requireAccess("passkey");
  const all = await threads.list();
  const waiting = all.filter(({ state }) => state === "waiting");
  const others = all.filter(({ state }) => state !== "waiting");

  return (
    <div className={styles.wide}>
      <Nav current="/threads" />
      <h1>Threads</h1>
      {all.length === 0 && <p className="soft">There are no threads yet.</p>}
      {waiting.length > 0 && (
        <section className={styles.section}>
          <h2>Waiting</h2>
          <ThreadList items={waiting} />
        </section>
      )}
      {others.length > 0 && (
        <section className={styles.section}>
          <h2>{waiting.length > 0 ? "Everything else" : "All threads"}</h2>
          <ThreadList items={others} />
        </section>
      )}
    </div>
  );
}
