"use client";

import { useActionState } from "react";
import { Field } from "@/app/field";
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
      {state.done && <Notice kind="success">{state.done}</Notice>}
      {state.error && <Notice kind="error">{state.error}</Notice>}
      {open && plan && (
        <>
          <form action={action} className="stack panel">
            <h2>Approve the plan</h2>
            <PlanFields threadId={threadId} plan={plan} />
            <Field label="Note" need="optional">
              <textarea name="note" maxLength={2000} />
            </Field>
            <button type="submit" name="decision" value="approved" className="primary" disabled={pending}>
              <Icon name="check" />
              {pending ? "Saving" : `Approve version ${plan.version}`}
            </button>
          </form>
          <details>
            <summary>
              <Icon name="open" />
              Request changes
            </summary>
            <form action={action} className="stack panel">
              <p className="soft">Write at least one comment.</p>
              <PlanFields threadId={threadId} plan={plan} />
              <Field label="Whole plan">
                <textarea name={`comment:${WHOLE_PLAN}`} maxLength={4000} />
              </Field>
              {plan.sections.map(({ id, title }) => (
                <Field key={id} label={title}>
                  <textarea name={`comment:${id}`} maxLength={4000} />
                </Field>
              ))}
              <button type="submit" name="decision" value="changes_requested" disabled={pending}>
                <Icon name="send" />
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
