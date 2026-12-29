import { Button } from "@anvil/ui/button";
import { Item, ItemList } from "@anvil/ui/item-list";
import { Activity, FileCheck, MessageCircleQuestionMark, Pencil, Timer, TriangleAlert, type LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ThreadSummary } from "@/lib/contracts/pr7";
import { duration } from "./format";
import { Section } from "./section";
import { When } from "./when";

type Reason = { rank: number; icon: LucideIcon; why: string; more?: string };

function reasonOf({ waitingFor, latestPlan, silentMs, longTask, turns, notPushed }: ThreadSummary): Reason | null {
  if (silentMs !== null) {
    return {
      rank: 0,
      icon: Activity,
      why: "The machine stopped answering",
      more: `No answer for ${duration(silentMs)}. It is cleaned up after 10 min.`,
    };
  }
  if (waitingFor === "approval") {
    return { rank: 1, icon: FileCheck, why: `Plan version ${latestPlan} needs your decision` };
  }
  if (waitingFor === "reply") {
    return { rank: 2, icon: MessageCircleQuestionMark, why: "The thread asked you a question" };
  }
  if (longTask) {
    return { rank: 3, icon: Timer, why: `This task has been running for ${duration(turns.at(-1)?.ms ?? 0)}` };
  }
  if (notPushed) return { rank: 4, icon: TriangleAlert, why: "Finished, but the commits were not pushed" };
  return null;
}

function Action({ thread: { id, waitingFor } }: { thread: ThreadSummary }) {
  if (waitingFor === "approval") {
    return (
      <Button asChild variant="default">
        <Link href={`/approvals/${id}`}>
          <FileCheck aria-hidden />
          Review plan
        </Link>
      </Button>
    );
  }
  return (
    <Button asChild>
      <Link href={`/threads/${id}${waitingFor === "reply" ? "#conversation" : ""}`}>
        {waitingFor === "reply" && <Pencil aria-hidden />}
        {waitingFor === "reply" ? "Answer" : "Open thread"}
      </Link>
    </Button>
  );
}

export function Attention({ threads }: { threads: ThreadSummary[] }) {
  const items = threads
    .flatMap((thread) => {
      const reason = reasonOf(thread);
      return reason ? [{ thread, ...reason }] : [];
    })
    .sort((a, b) => a.rank - b.rank);

  if (!items.length) {
    return (
      <Section title="Nothing needs you">
        <p className="text-sm text-muted-foreground">Approvals, questions and stuck threads show up here.</p>
      </Section>
    );
  }
  return (
    <Section title={items.length === 1 ? "1 thread needs your attention" : `${items.length} threads need your attention`}>
      <ItemList>
        {items.map(({ thread, icon, why, more }) => (
          <Item key={thread.id} icon={icon} title={why} action={<Action thread={thread} />}>
            <Link href={`/threads/${thread.id}`}>{thread.title}</Link>
            <p className="text-sm text-muted-foreground">
              {thread.projectName ?? "No project"}, created by {thread.createdByName}. {more ?? (
                <>
                  Updated <When at={thread.updatedAt} />
                </>
              )}
            </p>
          </Item>
        ))}
      </ItemList>
    </Section>
  );
}
