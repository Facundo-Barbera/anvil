import { CopyText } from "@anvil/ui/copy-text";
import { Facts } from "@anvil/ui/facts";
import { StatusBadge } from "@anvil/ui/status-badge";
import { Check, CircleX, File, Package } from "lucide-react";
import Link from "next/link";
import type { ArtifactPage } from "@/lib/artifacts";
import type { DeliveryOutput, ThreadDetail } from "@/lib/delegation/sources";
import { LossCard } from "../losses";
import { settledBecause, until } from "../place";
import { When } from "../when";
import { duration, fileSize, models, totalMs, usd } from "../format";

const access = { none: "no access", read: "can read", write: "can write" };

const results = {
  published: { icon: Check, word: "Pushed", tone: "neutral" },
  kept: { icon: Package, word: "Kept, not pushed", tone: "closed" },
  failed: { icon: CircleX, word: "Not pushed", tone: "problem" },
} as const;

function outputs({ status, message, branch, commit }: DeliveryOutput) {
  const { icon, word, tone } = results[status];
  return [
    {
      label: "Commits",
      value: (
        <>
          <StatusBadge icon={icon} tone={tone}>
            {word}
          </StatusBadge>
          {message && <p>{message}</p>}
        </>
      ),
    },
    ...(branch ? [{ label: "Branch", value: branch }] : []),
    ...(commit ? [{ label: "Commit", value: <CopyText label="commit" value={commit} /> }] : []),
  ];
}

function whereItIs({ settledAt, settledBecause: because, snoozedUntil, pinned }: ThreadDetail) {
  if (settledAt) {
    return [{ label: "Settled", value: <><When at={settledAt} />{because && `, ${settledBecause[because]}`}</> }];
  }
  if (snoozedUntil) return [{ label: "Snoozed", value: `Until ${until(snoozedUntil)}` }];
  return pinned ? [{ label: "List", value: "Pinned" }] : [];
}

export function Details({ thread, cost }: { thread: ThreadDetail; cost: number }) {
  const { id, state, turns, repository, pushed, latestPlan, planApproved } = thread;
  return (
    <div className="grid gap-3 text-sm">
      <p>
        <strong>{turns.length ? duration(totalMs(turns)) : state === "queued" ? "Starting" : "Not started"}</strong>
        {turns.length > 1 && ` across ${turns.length} turns`}
        {turns.length > 0 && `, ${usd(cost)} estimated`}
      </p>
      <Facts
        items={[
          ...(pushed ? outputs(pushed) : []),
          ...(latestPlan
            ? [
                {
                  label: "Plan",
                  value: (
                    <Link href={`/plans/${id}?version=${latestPlan}`} className="target">
                      Version {latestPlan}, {planApproved ? "approved" : "not approved yet"}
                    </Link>
                  ),
                },
              ]
            : []),
          ...whereItIs(thread),
          { label: "Project", value: thread.projectName ?? "No project" },
          ...(repository ? [{ label: "Repository", value: `${repository}, ${access[thread.access]}` }] : []),
          { label: "Last model", value: models[thread.model].name },
          { label: "Machine", value: thread.runsOn ?? "Chosen when it starts" },
          { label: "Created by", value: thread.createdByName },
          { label: "Thread", value: <CopyText label="thread" value={id} /> },
        ]}
      />
    </div>
  );
}

export function Losses({ losses }: { losses: ThreadDetail["losses"] }) {
  if (!losses.length) return null;
  return (
    <section className="grid gap-2 text-sm">
      <h2 className="text-sm font-medium">Lost machines</h2>
      {losses.map((loss) => (
        <LossCard key={loss.state_version} loss={loss} />
      ))}
    </section>
  );
}

export function Files({ files }: { files: ArtifactPage["items"] | null }) {
  if (!files) return <p className="text-sm text-muted-foreground">Files are not available right now.</p>;
  if (!files.length) return null;
  return (
    <section className="grid gap-2 text-sm">
      <h2 className="text-sm font-medium">Files</h2>
      <ul className="grid gap-1">
        {files.map(({ name, size, url }) => (
          <li key={url} className="flex items-start gap-2 touch:items-center">
            <File aria-hidden className="mt-0.5 size-4 shrink-0 touch:mt-0" />
            <a href={url} target="_blank" rel="noreferrer" className="target min-w-0 flex-1 wrap-anywhere">
              {name}
            </a>
            <span className="text-muted-foreground">{fileSize(size)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
