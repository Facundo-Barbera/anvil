import { Button } from "@anvil/ui/button";
import { Card } from "@anvil/ui/card";
import { CopyText } from "@anvil/ui/copy-text";
import { Facts } from "@anvil/ui/facts";
import { Item, ItemList } from "@anvil/ui/item-list";
import { StatusBadge } from "@anvil/ui/status-badge";
import { Check, CircleX, File, Package, Pause } from "lucide-react";
import Link from "next/link";
import type { ArtifactPage } from "@/lib/contracts/pr4";
import type { DeliveryOutput, ThreadDetail } from "@/lib/contracts/pr7";
import { duration, fileSize, totalMs, usd } from "../format";
import { Section } from "../section";

export function PlanUsed({ thread }: { thread: ThreadDetail }) {
  const { id, latestPlan, planApproved, latest_plan_sha256 } = thread;
  if (!latestPlan || !latest_plan_sha256) {
    return (
      <Section title="Plan used">
        <Card>
          <p className="text-muted-foreground">This thread has no plan.</p>
        </Card>
      </Section>
    );
  }
  return (
    <Section title="Plan used">
      <Card>
        <div>
          <StatusBadge icon={planApproved ? Check : Pause} tone={planApproved ? "neutral" : "attention"}>
            {planApproved ? "Approved" : "Not approved yet"}
          </StatusBadge>
        </div>
        <p>Version {latestPlan}</p>
        <p className="text-sm text-muted-foreground">
          sha256 <CopyText label="sha256" value={latest_plan_sha256} />
        </p>
        <Link href={`/plans/${id}?version=${latestPlan}`}>Read the plan</Link>
      </Card>
    </Section>
  );
}

export function TimeAndCost({ state, turns, cost }: Pick<ThreadDetail, "state" | "turns"> & { cost: number }) {
  const unstarted = state === "queued" && !turns.length;
  return (
    <Section title="Time and cost">
      <Card>
        <div className="flex flex-wrap justify-between gap-2 text-lg">
          <span>{turns.length ? duration(totalMs(turns)) : "Not started"}</span>
          {!unstarted && <span>{usd(cost)}</span>}
        </div>
        {turns.length > 0 && (
          <Facts
            items={turns.map(({ ms, live }, index) => ({
              label: `Turn ${index + 1}`,
              value: `${duration(ms)}${live ? " so far" : ""}`,
            }))}
          />
        )}
        {!unstarted && <p className="text-sm text-muted-foreground">Cost is the machine and its disk only, estimated.</p>}
      </Card>
    </Section>
  );
}

const access = { none: "No access", read: "Can read", write: "Can write" };

export function Details({ thread }: { thread: ThreadDetail }) {
  const { delivery } = thread;
  return (
    <Section title="Details">
      <Card>
        <Facts
          items={[
            { label: "Project", value: thread.projectName ?? "No project" },
            { label: "Created by", value: thread.createdByName },
            { label: "Repository", value: thread.repository ?? "None" },
            { label: "Access", value: access[thread.access] },
            { label: "Asks first", value: thread.ask_first ? "Yes, waits for approval" : "No" },
            {
              label: "Delivery",
              value: delivery ? (delivery.pullRequest ? "Pull request" : "Branch") : "Nothing is pushed",
            },
            { label: "Machine", value: thread.runsOn ?? "Chosen when it starts" },
            { label: "Model", value: thread.model ?? "Default" },
            { label: "Thread", value: <CopyText label="thread" value={thread.id} /> },
          ]}
        />
      </Card>
    </Section>
  );
}

const results = {
  published: { icon: Check, word: "Pushed", tone: "neutral" },
  kept: { icon: Package, word: "Kept, not pushed", tone: "closed" },
  failed: { icon: CircleX, word: "Not pushed", tone: "problem" },
} as const;

export function Outputs({ pushed }: { pushed: DeliveryOutput }) {
  const { icon, word, tone } = results[pushed.status];
  return (
    <Section title="Outputs">
      <Card>
        <div>
          <StatusBadge icon={icon} tone={tone}>
            {word}
          </StatusBadge>
        </div>
        {pushed.message && <p>{pushed.message}</p>}
        <Facts
          items={[
            ...(pushed.commit ? [{ label: "Commit", value: <CopyText label="commit" value={pushed.commit} /> }] : []),
            ...(pushed.branch ? [{ label: "Branch", value: pushed.branch }] : []),
          ]}
        />
      </Card>
    </Section>
  );
}

export function Files({ page }: { page: ArtifactPage | null }) {
  if (!page?.items.length) {
    return (
      <Section title="Files">
        <p className="text-sm text-muted-foreground">
          {page ? "This thread has not saved any files." : "Files are not available right now."}
        </p>
      </Section>
    );
  }
  return (
    <Section title="Files">
      <ItemList>
        {page.items.map(({ name, type, size, url }) => (
          <Item
            key={url}
            icon={File}
            title={name}
            action={
              <Button asChild>
                <a href={url} target="_blank" rel="noreferrer" aria-label={`Open ${name}`}>
                  Open
                </a>
              </Button>
            }
          >
            <p className="text-sm text-muted-foreground">
              {type}, {fileSize(size)}
            </p>
          </Item>
        ))}
      </ItemList>
      <p className="text-sm text-muted-foreground">
        Links last 5 minutes. Reload the page for new ones.{page.nextCursor && " Only the first 50 files are shown."}
      </p>
    </Section>
  );
}
