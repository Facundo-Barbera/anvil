import { Card } from "@anvil/ui/card";
import { Item, ItemList } from "@anvil/ui/item-list";
import { Clock, Play } from "lucide-react";
import Link from "next/link";
import type { ThreadSummary } from "@/lib/delegation/sources";
import type { listMachines } from "@/lib/machines/owner";
import { isOn } from "../machines/types";
import { duration, usd } from "./format";
import { Section } from "./section";

type Props = Pick<Awaited<ReturnType<typeof listMachines>>, "machines" | "spend"> & { threads: ThreadSummary[] };

export function Machines({ threads, machines, spend }: Props) {
  const working = threads.filter(({ state }) => state === "running" || state === "queued");
  const on = machines.filter(isOn);
  const costOf = (list: typeof machines) => list.reduce((total, { estimated_cost_usd }) => total + estimated_cost_usd, 0);
  return (
    <Section title="Machines">
      <Card>
        <p>
          <strong>{on.length ? `${on.length} running` : "No machines running"}</strong>
          {on.length > 0 && `, ${usd(costOf(on))} so far`}
        </p>
        {working.length > 0 ? (
          <ItemList>
            {working.map(({ id, title, turns, state, startSeconds }) => {
              const queued = state === "queued";
              return (
                <Item key={id} icon={queued ? Clock : Play} title={<Link href={`/threads/${id}`}>{title}</Link>}>
                  <p className="text-sm text-muted-foreground">
                    {queued
                      ? startSeconds === null
                        ? "Starting now"
                        : `Starting the machine, about ${startSeconds} s`
                      : `Working for ${duration(turns.at(-1)?.ms ?? 0)}, ${usd(costOf(on.filter(({ thread_id }) => thread_id === id)))}`}
                  </p>
                </Item>
              );
            })}
          </ItemList>
        ) : (
          <p className="text-sm text-muted-foreground">Each thread gets its own machine when it starts.</p>
        )}
        <p className="flex flex-wrap justify-between gap-2">
          Estimated this month <strong>{usd(spend)}</strong>
        </p>
        <Link href="/machines">See machines</Link>
      </Card>
    </Section>
  );
}
