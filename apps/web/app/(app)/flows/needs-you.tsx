"use client";

import { Button } from "@anvil/ui/components/ui/button";
import { EmptyState } from "@anvil/ui/empty-state";
import { Item, ItemList } from "@anvil/ui/item-list";
import { Notice } from "@anvil/ui/notice";
import { Check, FileCheck, MessageCircleQuestion } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { forYou } from "@anvil/server/recipes/steps";
import type { RunSummary } from "@/lib/recipes/view";
import { AppLink } from "../going";
import { useRuns } from "../run-store";
import { When } from "../threads/when";
import { plainAsk, Question } from "./question";

type Answered = { question: string; choice: string; error?: string };

export function NeedsYou({ runs }: { runs: RunSummary[] }) {
  const { setTab } = useRuns();
  const [chosen, setChosen] = useState<string | null>(null);
  const [answered, setAnswered] = useState<Answered | null>(null);
  const top = useRef<HTMLDivElement>(null);
  const open = runs
    .flatMap((run) => run.asks.filter(forYou).map((ask) => ({ key: `${run.id} ${ask.wait}`, run, ask })))
    .sort((a, b) => a.ask.since.localeCompare(b.ask.since));
  const plans = runs.flatMap((run) => run.plans.map((thread) => ({ thread, run })));
  const current = open.find(({ key }) => key === chosen) ?? open[0];
  const others = open.filter((item) => item !== current);

  // The next question takes the place of the one that was answered, also for who reads with a screen reader.
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    top.current?.scrollIntoView({ block: "start" });
    (top.current?.querySelector<HTMLElement>("[data-question]") ?? top.current)?.focus({ preventScroll: true });
  });

  return (
    <div ref={top} tabIndex={-1} className="grid scroll-mt-4 gap-6 *:min-w-0">
      {answered &&
        (answered.error ? (
          <Notice kind="error" title="Your answer was not saved">
            <p>
              {answered.question} {answered.error}
            </p>
          </Notice>
        ) : (
          <p role="status" className="flex items-start gap-2 text-sm">
            <Check aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0 wrap-anywhere">
              You answered “{answered.choice}” to: {answered.question}
            </span>
          </p>
        ))}
      {current ? (
        <Question
          key={current.key}
          run={current.run}
          ask={current.ask}
          place={`${open.indexOf(current) + 1} of ${open.length}`}
          onAnswer={(next) => {
            moved.current = !next.error;
            // Also after the last one, so that what was answered can still be read.
            setTab("needs-you");
            setAnswered(next);
          }}
        />
      ) : (
        plans.length === 0 && (
          <EmptyState title="Nothing needs you" description="When a flow asks something, it shows up here with what you need to decide.">
            <Button variant="secondary" onClick={() => setTab("runs")}>See the runs</Button>
          </EmptyState>
        )
      )}
      {plans.length > 0 && (
        <section className="grid gap-1">
          <h2>Plans to decide</h2>
          <ItemList>
            {plans.map(({ thread, run }) => (
              <Item key={thread} icon={FileCheck} title={<AppLink href={`/plans/${thread}`} className="target">Read the plan for: {run.title}</AppLink>}>
                <p className="text-sm text-muted-foreground">
                  {run.flow}, {run.projectName}
                </p>
              </Item>
            ))}
          </ItemList>
        </section>
      )}
      {others.length > 0 && (
        <section className="grid gap-1">
          <h2>Also waiting</h2>
          <ItemList>
            {others.map(({ key, run, ask }) => (
              <Item
                key={key}
                icon={MessageCircleQuestion}
                title={run.title}
                action={
                  <Button
                    variant="secondary"
                    aria-label={`Answer: ${run.title}`}
                    onClick={() => {
                      moved.current = true;
                      setChosen(key);
                    }}
                  >
                    Answer
                  </Button>
                }
              >
                <p className="text-sm">{plainAsk(ask.ask)}</p>
                <p className="text-sm text-muted-foreground">
                  {run.flow}, {run.projectName}, asked <When at={ask.since} />
                </p>
              </Item>
            ))}
          </ItemList>
        </section>
      )}
    </div>
  );
}
