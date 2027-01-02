import { Card, CardTitle } from "@anvil/ui/card";
import { DataTable } from "@anvil/ui/data-table";
import { Notice } from "@anvil/ui/notice";
import { PageHeader } from "@anvil/ui/page-header";
import { ArrowLeft, ArrowRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Hub } from "@/app/(mockups)/plans/mockups/hub";
import { requireAccess } from "@/lib/session";
import { looks } from "./looks";

export const metadata: Metadata = { title: "Mockups - anvil" };

const comparison = [
  { question: "Where is it", graph: "At the last badge of a stack", loop: "The round that is open", rounds: "Last column, marked", timeline: "At the line on the right", chapters: "First card, open" },
  { question: "What ran in parallel", graph: "Side by side, the clearest with Loop", loop: "Side by side", rounds: "A bar beside the rows, with the word", timeline: "Bars that overlap, the clearest of the three", chapters: "Side by side in one box" },
  { question: "What went back, and why", graph: "A list below, and a press marks both ends", loop: "On the edge of the frame, one at a time", rounds: "At the head of each round", timeline: "Only the sign, the reason after a press", chapters: "A full sentence for each round, the clearest" },
  { question: "The same stage in each round", graph: "A badge for each round, one below the other", loop: "The frame turns to another round", rounds: "One row, the clearest of the three", timeline: "One row, short stages are slivers", chapters: "Each round has to be opened" },
  { question: "Where the time went", graph: "After a press", loop: "After a press", rounds: "As numbers", timeline: "Seen at once", chapters: "As numbers" },
  { question: "On a phone", graph: "Fits, from top to bottom", loop: "Fits, from top to bottom", rounds: "Scrolls sideways, opens at the last round", timeline: "Scrolls sideways, the weakest", chapters: "Fits, the best of the three" },
  { question: "With 20 rounds", graph: "Same size, the earlier ones are counted", loop: "Same size, more numbers on the frame", rounds: "Wider, never higher", timeline: "Same size, bars get thin", chapters: "One more card for each" },
];

const borrowed = [
  { from: "GitHub Actions", href: "https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs", what: "An attempt is a version of the same run, and not more nodes in the graph." },
  { from: "Buildkite", href: "https://buildkite.com/docs/pipelines/build-page", what: "What failed or needs somebody comes first, parallel jobs are one line, and the graph is not the way to read a large build." },
  { from: "Temporal", href: "https://temporal.io/blog/the-dark-magic-of-workflow-exploration", what: "The same history at several depths: a compact one, one over time, and all of it." },
  { from: "Argo Workflows", href: "https://github.com/argoproj/argo-workflows/discussions/12676", what: "What to avoid: each retry as a node of its own, which people then ask how to fold." },
  { from: "Linear", href: "https://linear.app/docs/initiative-and-project-updates", what: "Only the newest update is open, and the older ones are history." },
  { from: "Vercel", href: "https://vercel.com/docs/deployments", what: "State and time first, and the output behind something to open." },
  { from: "T3 Code", href: "https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/thread-sidebar.md", what: "A folded group shows the state that is most urgent inside it." },
];

// Every mockup, to choose from. Plans leads here, and all of it goes away after the choice.
export default async function Mockups() {
  await requireAccess("passkey");
  return (
    <>
      <PageHeader
        title="Mockups"
        back={
          <Link href="/plans" className="target inline-flex items-center gap-2 text-sm">
            <ArrowLeft aria-hidden className="size-4" />
            All plans
          </Link>
        }
      />
      <Hub />
      <p className="max-w-[72ch]">
        Graph and Loop are new, and no line of theirs goes back. The other three were turned down and stay to compare. Each one shows the same real flows, with the same four answers: where it is, what failed or waits, what went back and what ran in
        parallel. Small steps around a check are part of it, so 26 steps are 20 stages in 9 rows.
      </p>
      <ul className="grid gap-4 xl:grid-cols-3">
        {Object.entries(looks).map(([look, { title, words }]) => (
          <li key={look} className="grid">
            <Card>
              <CardTitle>{title}</CardTitle>
              <p className="text-sm text-muted-foreground">{words}</p>
              <p className="grid gap-2 text-sm">
                {[
                  { query: "", label: "5 rounds, at the end" },
                  { query: "?flow=long&at=2+min", label: "While two things run" },
                  { query: "?flow=failed&at=2+min", label: "While it needs you" },
                ].map(({ query, label }) => (
                  <Link key={label} href={`/plans/mockups/${look}${query}`} prefetch={false} className="target inline-flex items-center gap-2">
                    <ArrowRight aria-hidden className="size-4" />
                    {label}
                  </Link>
                ))}
              </p>
            </Card>
          </li>
        ))}
      </ul>
      <Notice kind="info" title="Recommended: Graph">
        <p>
          A long flow is the same few stages again and again, so each one is drawn once and its rounds are badges on it. The graph keeps its shape
          however many rounds there are, and all of it is seen at once. Loop is calmer, but shows one round at a time. What both take from others is
          in <Link href="/plans/mockups/graph-references">How others show loops</Link>.
        </p>
      </Notice>
      <section className="grid gap-3 *:min-w-0">
        <h2>Compared</h2>
        <DataTable
          label="The mockups compared"
          stacked
          rows={comparison}
          rowKey={({ question }) => question}
          columns={[
            { header: "Question", onSmall: "title", cell: ({ question }) => <span className="font-medium">{question}</span> },
            { header: "Graph", onSmall: "row", cell: ({ graph }) => graph },
            { header: "Loop", onSmall: "row", cell: ({ loop }) => loop },
            { header: "Rounds", onSmall: "row", cell: ({ rounds }) => rounds },
            { header: "Timeline", onSmall: "row", cell: ({ timeline }) => timeline },
            { header: "Chapters", onSmall: "row", cell: ({ chapters }) => chapters },
          ]}
        />
      </section>
      <section className="grid gap-3">
        <h2>Taken from others</h2>
        <ul className="grid gap-2 text-sm/5">
          {borrowed.map(({ from, href, what }) => (
            <li key={from} className="grid gap-x-4 desk:grid-cols-[10rem_minmax(0,1fr)]">
              <a href={href} target="_blank" rel="noreferrer" className="target">{from}</a>
              <span>{what}</span>
            </li>
          ))}
        </ul>
      </section>
      <p className="max-w-[72ch] text-sm text-muted-foreground">
        To see a flow of yours, add its id to the address of a mockup: <code className="wrap-anywhere">/plans/mockups/graph?run=run_…</code>
      </p>
    </>
  );
}
