"use client";

import { Button } from "@anvil/ui/components/ui/button";
import { Card, CardHeader, CardTitle } from "@anvil/ui/card";
import { ItemList } from "@anvil/ui/item-list";
import { Notice } from "@anvil/ui/notice";
import { Workflow } from "lucide-react";
import { useActionState } from "react";
import { Run } from "../flows/run-list";
import { AppLink } from "../going";
import { useRuns } from "../run-store";
import { When } from "../threads/when";
import { runFlow } from "./actions";

type Props = {
  threadId: string;
  version: number;
  runs: { id: string; createdAt: string }[];
  // How the steps go, or null when the project has nowhere for a flow to work.
  words: string | null;
};

// An approved plan as a flow: its runs, as the browser knows them now, and the button that starts one.
export function PlanFlow({ threadId, version, runs, words }: Props) {
  const [state, action, pending] = useActionState(runFlow, {});
  const known = useRuns().runs;
  if (!words && !runs.length) return null;
  return (
    <Card aria-label="Flow">
      <CardHeader>
        <CardTitle>
          <Workflow aria-hidden />
          Flow
        </CardTitle>
        {words && (
          <form action={action}>
            <input type="hidden" name="thread_id" value={threadId} />
            <input type="hidden" name="plan_version" value={version} />
            <Button variant="secondary" type="submit" disabled={pending}>
              <Workflow aria-hidden />
              {pending ? "Starting" : runs.length ? "Run it again" : "Run as a flow"}
            </Button>
          </form>
        )}
      </CardHeader>
      {words && <p className="text-sm text-muted-foreground">Each step has a thread of its own. {words}</p>}
      {state.error && (
        <Notice kind="error" title="The flow did not start">
          <p>{state.error}</p>
        </Notice>
      )}
      {runs.length > 0 && (
        <ItemList>
          {runs.map(({ id, createdAt }) => {
            const run = known?.find((item) => item.id === id);
            return run ? (
              <Run key={id} run={run} />
            ) : (
              <li key={id} className="py-4">
                <AppLink href={`/flows/${id}`} className="target">
                  Run started <When at={createdAt} />
                </AppLink>
              </li>
            );
          })}
        </ItemList>
      )}
    </Card>
  );
}
