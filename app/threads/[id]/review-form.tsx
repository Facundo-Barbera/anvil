"use client";

import { useActionState } from "react";
import { Icon } from "@/app/icons";
import { Notice } from "@/app/notice";
import { WHOLE_PLAN, type PlanDocument } from "@/lib/contracts/pr7";
import { review } from "../actions";

type Props = {
  threadId: string;
  open: boolean;
  plan: Omit<PlanDocument, "html"> | null;
};

export function ReviewForm({ threadId, open, plan }: Props) {
  const [state, action, pending] = useActionState(review, {});

  return (
    <>
      {state.done && <Notice kind="info">{state.done}</Notice>}
      {state.error && <Notice kind="error">{state.error}</Notice>}
      {open && plan && (
        <>
          <form action={action} className="stack">
            <PlanFields threadId={threadId} plan={plan} />
            <label>
              Note (optional)
              <textarea name="note" maxLength={2000} />
            </label>
            <button type="submit" name="decision" value="approved" className="primary" disabled={pending}>
              <Icon name="check" />
              {pending ? "Saving" : `Approve version ${plan.version}`}
            </button>
          </form>
          <details>
            <summary>Request changes</summary>
            <form action={action} className="stack">
              <PlanFields threadId={threadId} plan={plan} />
              <label>
                Whole plan
                <textarea name={`comment:${WHOLE_PLAN}`} maxLength={4000} />
              </label>
              {plan.sections.map(({ id, title }) => (
                <label key={id}>
                  {title}
                  <textarea name={`comment:${id}`} maxLength={4000} />
                </label>
              ))}
              <button type="submit" name="decision" value="changes_requested" disabled={pending}>
                {pending ? "Saving" : "Send comments"}
              </button>
            </form>
          </details>
        </>
      )}
    </>
  );
}

function PlanFields({ threadId, plan }: { threadId: string; plan: Omit<PlanDocument, "html"> }) {
  return (
    <>
      <input type="hidden" name="thread_id" value={threadId} />
      <input type="hidden" name="plan_version" value={plan.version} />
      <input type="hidden" name="plan_sha256" value={plan.sha256} />
    </>
  );
}
