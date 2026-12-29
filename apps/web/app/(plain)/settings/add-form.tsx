"use client";

import { useActionState, type ReactNode } from "react";
import { Icon } from "@/app/icons";
import { Notice } from "@/app/notice";
import type { FormState } from "./actions";

type Props = {
  action: (state: FormState, form: FormData) => Promise<FormState>;
  label: string;
  children: ReactNode;
};

export function AddForm({ action, label, children }: Props) {
  const [state, submit, pending] = useActionState(action, {});

  return (
    <form action={submit} className="stack">
      {children}
      <button type="submit" disabled={pending}>
        <Icon name="plus" />
        {pending ? "Saving" : label}
      </button>
      {state.error && <Notice kind="error">{state.error}</Notice>}
    </form>
  );
}
