import { Button } from "@anvil/ui/button";
import { Item, ItemList } from "@anvil/ui/item-list";
import { Activity, FileCheck, Timer, TriangleAlert, type LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ThreadSummary } from "@/lib/delegation/sources";
import { duration } from "./format";
import { Section } from "./section";
import { When } from "./when";

type News = { rank: number; icon: LucideIcon; what: string; more?: string };

function newsOf({ waitingFor, latestPlan, silentMs, longTask, turns, notPushed }: ThreadSummary): News | null {
  if (waitingFor) return { rank: 0, icon: FileCheck, what: `Plan version ${latestPlan} waits for approval` };
  if (silentMs !== null) {
    return {
      rank: 1,
      icon: Activity,
      what: "The machine stopped answering",
      more: `No answer for ${duration(silentMs)}. It is cleaned up after 10 min.`,
    };
  }
  if (longTask) {
    return { rank: 2, icon: Timer, what: `This task has been running for ${duration(turns.at(-1)?.ms ?? 0)}` };
  }
  if (notPushed) return { rank: 3, icon: TriangleAlert, what: "Finished, but the commits were not pushed" };
  return null;
}

export function Attention({ threads }: { threads: ThreadSummary[] }) {
  const items = threads
    .flatMap((thread) => {
      const news = newsOf(thread);
      return news ? [{ thread, ...news }] : [];
    })
    .sort((a, b) => a.rank - b.rank);
  const plans = threads.filter(({ waitingFor }) => waitingFor).length;
  const title = plans === 0 ? "Nothing needs you" : plans === 1 ? "1 plan to approve" : `${plans} plans to approve`;

  return (
    <Section title={title}>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Threads run on their own. Plans that a project wants approved, and news about threads, show up here.
        </p>
      ) : (
        <ItemList>
          {items.map(({ thread, icon, what, more }) => (
            <Item
              key={thread.id}
              icon={icon}
              title={what}
              action={
                thread.waitingFor && (
                  <Button asChild variant="default">
                    <Link href={`/approvals/${thread.id}`}>
                      <FileCheck aria-hidden />
                      Review plan
                    </Link>
                  </Button>
                )
              }
            >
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
      )}
    </Section>
  );
}
