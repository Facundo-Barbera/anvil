import { Button } from "@anvil/ui/components/ui/button";
import { Card, CardHeader, CardTitle } from "@anvil/ui/card";
import { Markdown } from "@anvil/ui/markdown";
import { Notice } from "@anvil/ui/notice";
import { GitPullRequest } from "lucide-react";
import type { ThreadDetail } from "@/lib/delegation/sources";
import { setupOfThread } from "@anvil/server/setup";
import { History } from "../threads/[id]/history";
import { WorkState } from "./work-state";

function wordsOf({ state, planApproved, latestPlan }: ThreadDetail) {
  const working = state === "queued" || state === "running";
  if (!planApproved) return working ? "The thread is writing the next version. Nothing is changed until you approve one." : "The thread ended without an approved plan.";
  if (working) return `The thread does what version ${latestPlan} says. This page follows it.`;
  return state === "done" ? "The work is done. This is what the thread answered." : null;
}

// What became of a plan after its decision: the turns of the thread, and its result.
export function PlanWork({ thread, response }: { thread: ThreadDetail; response: string | null }) {
  const { id, failure, stopped, pushed } = thread;
  const words = wordsOf(thread);
  return (
    <Card aria-label="Work">
      <CardHeader>
        <CardTitle>Work</CardTitle>
        <WorkState id={id} />
      </CardHeader>
      {words && <p className="text-sm text-muted-foreground">{words}</p>}
      {response && <Markdown>{response}</Markdown>}
      {failure && (
        <Notice kind={stopped ? "info" : "error"} title={stopped ? "You stopped this thread" : "The work stopped before it was done"}>
          {!stopped && <p>{failure.message}</p>}
          <p>Open the thread to continue it with a new message.</p>
        </Notice>
      )}
      {pushed?.status === "failed" && (
        <Notice kind="error" title="The commits were not pushed">
          <p>{pushed.message}</p>
        </Notice>
      )}
      {pushed?.pull_request_url && (
        <div>
          <Button variant="secondary" render={<a href={pushed.pull_request_url} />}>
            <GitPullRequest aria-hidden />
            Open pull request
          </Button>
        </div>
      )}
      <History thread={thread} setup={setupOfThread(thread)} pushes={[]} open />
    </Card>
  );
}
