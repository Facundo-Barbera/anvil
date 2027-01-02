import { DataTable } from "@anvil/ui/data-table";
import { Notice } from "@anvil/ui/notice";
import { PageHeader } from "@anvil/ui/page-header";
import { ArrowLeft, ExternalLink } from "lucide-react";
import type { Metadata } from "next";
import Image, { type StaticImageData } from "next/image";
import Link from "next/link";
import { requireAccess } from "@/lib/session";
import airflow from "./shots/airflow.webp";
import argo from "./shots/argo.webp";
import dagster from "./shots/dagster.webp";
import gha from "./shots/gha.webp";
import nodered from "./shots/nodered.webp";
import prefect from "./shots/prefect.webp";
import sfn from "./shots/sfn.webp";
import temporal from "./shots/temporal.webp";

export const metadata: Metadata = { title: "How others show loops - anvil" };

type Reference = {
  name: string;
  // What its graph does with a step that runs again, in a few words, and whether it can draw a line back.
  way: string;
  lineBack: "Yes" | "Hidden" | "No";
  rounds: string;
  says: string;
  takes: string;
  links: { label: string; href: string }[];
  shot?: { image: StaticImageData; alt: string };
};

const references: Reference[] = [
  {
    name: "Airflow", way: "One node, tries behind it", lineBack: "No", rounds: "Numbered buttons with an icon",
    says: "A task that was tried again stays one task. Its details have a row of tries, each with its number and how it ended, and each with its own log.",
    takes: "The badge of a round in Graph: number, icon and, for us, also the word.",
    links: [{ label: "Task instance history", href: "https://airflow.apache.org/docs/apache-airflow/stable/core-concepts/dag-run.html" }],
    shot: { image: airflow, alt: "Airflow: a task with the tries 1 and 2 failed and 3 passed, as three small buttons" },
  },
  {
    name: "Step Functions", way: "One node, a list of iterations", lineBack: "Yes", rounds: "A menu in the graph, a tree in the table",
    says: "The graph shows one iteration of a Map at a time and a menu changes it. The table has every iteration as a row, with its tries as small blocks. A Choice that leads to an earlier state is still a line back.",
    takes: "One round at a time inside of a frame, in Loop. We count from 1 and not from 0.",
    links: [{ label: "Execution details", href: "https://docs.aws.amazon.com/step-functions/latest/dg/concepts-view-execution-details.html" }],
    shot: { image: sfn, alt: "Step Functions: a table with the iterations 0 to 3 of a Map, each with its state, its time and its tries" },
  },
  {
    name: "Windmill", way: "A frame around the steps", lineBack: "No", rounds: "Chosen in the graph",
    says: "A for or while loop is a block with its steps inside. The iteration to look at is picked in the graph itself, and the top of the block says how that iteration ended.",
    takes: "The frame of Loop, with the round chosen on it. The closest to what we need.",
    links: [
      { label: "Pick an iteration in the graph", href: "https://www.windmill.dev/changelog/flow-status-viewer" },
      { label: "While loops", href: "https://www.windmill.dev/docs/flows/while_loops" },
    ],
  },
  {
    name: "Temporal", way: "No graph, one bar for each activity", lineBack: "No", rounds: "An icon with the number of the try",
    says: "An activity that is tried again keeps its bar on the timeline, with a retry icon and the number of the try. The compact history groups the events of an activity.",
    takes: "That a repeat is a number on the same thing, and not a new thing.",
    links: [{ label: "Timeline view", href: "https://temporal.io/blog/lets-visualize-a-workflow" }, { label: "Web UI", href: "https://docs.temporal.io/web-ui" }],
    shot: { image: temporal, alt: "Temporal: a timeline where one activity has a retry icon with the number 6" },
  },
  {
    name: "Inngest", way: "No graph, a list with bars", lineBack: "No", rounds: "A bar for each attempt, with a badge",
    says: "Every attempt of a step is a bar of its own in the trace, and its details say which attempt it is. The badge is red or green, which is not enough for everyone.",
    takes: "What to avoid: how it ended told by a color alone.",
    links: [{ label: "Traces", href: "https://www.inngest.com/docs/platform-and-operations/traces" }],
  },
  {
    name: "GitHub Actions", way: "Each attempt is a new version of the run", lineBack: "No", rounds: "An attempt of the whole run",
    says: "Jobs never lead back. To run one again makes a new attempt with what depends on it, and the graph keeps its shape. The jobs of a matrix are folded into one box that says how many are done.",
    takes: "Parallel work in one column, small nodes, and a graph that keeps its shape.",
    links: [
      { label: "Run jobs again", href: "https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs" },
      { label: "The graph", href: "https://docs.github.com/en/actions/how-tos/monitor-workflows/use-the-visualization-graph" },
    ],
    shot: { image: gha, alt: "GitHub Actions: small jobs from left to right, with a matrix folded into one box that says 3 of 3 jobs are completed" },
  },
  {
    name: "n8n", way: "A line back to an earlier node", lineBack: "Yes", rounds: "Not in the graph",
    says: "A loop is made by joining the output of a node to the input of one before it. Loop Over Items has one output for the loop and one for when it is done.",
    takes: "What to avoid: with more than one loop, the lines back are what fills the graph.",
    links: [{ label: "Loop", href: "https://docs.n8n.io/build/flow-logic/loop" }, { label: "Loop Over Items", href: "https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.splitinbatches" }],
  },
  {
    name: "Node-RED", way: "Two link nodes in place of a long line", lineBack: "Hidden", rounds: "Not shown, it has no runs",
    says: "A pair of link nodes joins two places without a line across everything. The docs say it helps to keep lines from crossing from right to left. The dashed line shows when one of them is selected.",
    takes: "Both ends marked only when somebody asks, as a press on “Went back” does in Graph.",
    links: [{ label: "Flow structure", href: "https://nodered.org/docs/developing-flows/flow-structure" }],
    shot: { image: nodered, alt: "Node-RED: two link nodes joined by a dashed line" },
  },
  {
    name: "LangGraph Studio", way: "A line back, and the steps as a list", lineBack: "Yes", rounds: "As a list of steps next to the graph",
    says: "The graph is what the code says, with its loops as lines. What really ran is the history of the thread next to it, where any step can be run again from there.",
    takes: "The story apart from the shape: the graph for where, a list for what happened.",
    links: [{ label: "Use Studio", href: "https://docs.langchain.com/langsmith/use-studio" }, { label: "Graphs and loops", href: "https://docs.langchain.com/oss/python/langgraph/graph-api" }],
  },
  {
    name: "Argo Workflows", way: "A new node for each one", lineBack: "No", rounds: "A number in the name of the node",
    says: "Every item of a loop and every retry is another node, named with its number. People ask how to fold them, and the answer is a filter that hides them.",
    takes: "What to avoid, and what our flow page does today: the graph grows with each round.",
    links: [{ label: "Retries in the graph", href: "https://github.com/argoproj/argo-workflows/discussions/12676" }, { label: "Loops", href: "https://argo-workflows.readthedocs.io/en/latest/walk-through/loops/" }],
    shot: { image: argo, alt: "Argo Workflows: three items of a loop as three nodes between the first and the last one" },
  },
  {
    name: "Prefect", way: "The graph lies on an axis of time", lineBack: "No", rounds: "Further to the right",
    says: "When a run is tried again its tasks appear once more, later on the same axis. It is clear when it happened, and the lines between the small bars are hard to follow.",
    takes: "Nothing for the graph. It is close to Timeline, which was turned down.",
    links: [{ label: "Failed steps and run history", href: "https://www.prefect.io/blog/recover-failed-pipeline-steps-and-inspect-run-history" }],
    shot: { image: prefect, alt: "Prefect: the tasks of a first try on the left and the same tasks again on the right" },
  },
  {
    name: "Dagster", way: "A graph without loops, and bars over time", lineBack: "No", rounds: "As another run",
    says: "The steps of a run are bars with lines between them, and next to them lists of what runs, failed and succeeded. To do it again from a failure is another run, linked to the first.",
    takes: "What failed and what goes on is said in a list, and does not have to be found in the graph.",
    links: [{ label: "Run details", href: "https://docs.dagster.io/guides/operate/webserver" }],
    shot: { image: dagster, alt: "Dagster: bars of steps over time, with lists of the steps by their state on the right" },
  },
];

export default async function GraphReferences() {
  await requireAccess("passkey");
  return (
    <>
      <PageHeader
        title="How others show loops"
        back={
          <Link href="/plans/mockups" className="target inline-flex items-center gap-2 text-sm">
            <ArrowLeft aria-hidden className="size-4" />
            Compare the mockups
          </Link>
        }
      />
      <Notice kind="info" title="Two ways to show a round without a line back">
        <p>
          One keeps a single node and numbers its rounds, as Airflow and Temporal do. The other puts a frame around what repeats and shows one round at a
          time, as Windmill does and Step Functions does for a Map. The first is <Link href="/plans/mockups/graph">Graph</Link>, the second is <Link href="/plans/mockups/loop">Loop</Link>.
        </p>
      </Notice>
      <section className="grid gap-3 *:min-w-0">
        <h2>Compared</h2>
        <DataTable
          label="How twelve tools show a step that runs again"
          stacked
          rows={references}
          rowKey={({ name }) => name}
          columns={[
            { header: "Tool", onSmall: "title", cell: ({ name }) => <a href={`#${name.replaceAll(" ", "-")}`} className="font-medium">{name}</a> },
            { header: "In the graph", onSmall: "row", cell: ({ way }) => way },
            { header: "Line back", onSmall: "row", cell: ({ lineBack }) => lineBack },
            { header: "Its rounds", onSmall: "row", cell: ({ rounds }) => rounds },
          ]}
        />
      </section>
      <ul className="grid gap-8">
        {references.map(({ name, says, takes, links, shot }) => (
          <li key={name} id={name.replaceAll(" ", "-")} className="grid scroll-mt-4 content-start gap-x-8 gap-y-3 border-t pt-4 *:min-w-0 lg:grid-cols-2">
            <div className="grid content-start gap-3">
              <h2>{name}</h2>
              <p>{says}</p>
              <p>
                <span className="font-strong">For us: </span>
                {takes}
              </p>
              <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                {links.map(({ label, href }) => (
                  <a key={href} href={href} target="_blank" rel="noreferrer" className="target inline-flex items-center gap-1.5">
                    <ExternalLink aria-hidden className="size-3.5" />
                    {label}
                  </a>
                ))}
              </p>
            </div>
            {shot ? (
              <a href={shot.image.src} target="_blank" rel="noreferrer" title="Open the picture" className="justify-self-start overflow-clip rounded-lg border">
                <Image src={shot.image} alt={shot.alt} unoptimized className="h-auto max-w-full" />
              </a>
            ) : (
              <p className="text-sm text-muted-foreground">No picture here. The links lead to what its docs say.</p>
            )}
          </li>
        ))}
      </ul>
      <p className="max-w-[72ch] text-sm text-muted-foreground">Read on 2 January 2027. The pictures are from the page of each tool that is linked next to them, and belong to their owners.</p>
    </>
  );
}
