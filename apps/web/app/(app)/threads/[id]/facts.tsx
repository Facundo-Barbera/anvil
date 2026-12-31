import { CopyText } from "@anvil/ui/copy-text";
import { Facts } from "@anvil/ui/facts";
import { StatusBadge } from "@anvil/ui/status-badge";
import { Check, CircleX, File, GitMerge, Package } from "lucide-react";
import Link from "next/link";
import type { ArtifactPage } from "@/lib/artifacts";
import type { DeliveryOutput, ThreadDetail } from "@/lib/delegation/sources";
import type { Pace } from "@/lib/threads/model-calls";
import { Elapsed } from "../../elapsed";
import { LossCard } from "../losses";
import { settledBecause, until } from "../place";
import { When } from "../when";
import { duration, fileSize, models, totalMs, usd } from "../format";

const access = { none: "no access", read: "can read", write: "can write" };

const results = {
  published: { icon: Check, word: "Pushed", tone: "neutral" },
  kept: { icon: Package, word: "Kept, not pushed", tone: "closed" },
  failed: { icon: CircleX, word: "Not pushed", tone: "problem" },
  conflict: { icon: GitMerge, word: "Not delivered: conflict", tone: "problem" },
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

const seconds = (ms: number | null) => `${((ms ?? 0) / 1000).toFixed(1)} s`;

const tokens = (count: number) =>
  new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(count);

// How much of the time was the model, and whether it wrote for long or only took long to begin.
function paceFacts(pace: Pace) {
  const cached = pace.input_tokens ? Math.round((100 * pace.cached_tokens) / pace.input_tokens) : 0;
  return [
    ...(pace.calls
      ? [
          { label: "Model time", value: `${duration(pace.total_ms)} in ${pace.calls} calls, ${duration(pace.wait_ms)} of it until they began to answer` },
          { label: "One call", value: `${seconds(pace.median_ms)} median, ${seconds(pace.p90_ms)} at the 90th percentile` },
          { label: "Tokens read", value: `${tokens(pace.input_tokens)}, ${cached}% from the cache, at most ${tokens(pace.context_tokens)} at once` },
          { label: "Tokens written", value: `${tokens(pace.output_tokens)}, ${tokens(pace.thinking_tokens)} of them thinking` },
        ]
      : []),
    { label: "Compactions", value: pace.compactions },
    { label: "Retried calls", value: pace.retries },
  ];
}

export function Details({ thread, cost, pace }: { thread: ThreadDetail; cost: number; pace: Pace | null }) {
  const { id, state, turns, repository, pushed, latestPlan, planApproved } = thread;
  const last = turns.at(-1);
  return (
    <div className="grid gap-3 text-sm">
      <p>
        <strong>{last?.ms === null ? <Elapsed from={last.startedAt} before={totalMs(turns)} /> : last ? duration(totalMs(turns)) : state === "queued" ? "Starting" : "Not started"}</strong>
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
          ...(pace ? paceFacts(pace) : []),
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
