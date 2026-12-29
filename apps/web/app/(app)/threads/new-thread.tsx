"use client";

import { Checkbox, Field, Select, Textarea } from "@anvil/ui/field";
import { Plus } from "lucide-react";
import type { Named } from "@/lib/contracts/pr7";
import { ActionDialog } from "../action-dialog";
import { startThread } from "./thread-actions";

type Props = { projects: Named[]; primary?: boolean; onStarted?: () => Promise<void> };

export function NewThread({ projects, primary, onStarted }: Props) {
  return (
    <ActionDialog
      trigger="New thread"
      icon={<Plus aria-hidden />}
      primary={primary}
      title="Start a thread"
      confirm="Start thread"
      action={async (form) => {
        const result = await startThread(form);
        if (!result.error) await onStarted?.();
        return result;
      }}
    >
      <Field label="What result do you want?" note="required">
        <Textarea name="prompt" required maxLength={100_000} />
      </Field>
      <Field label="Project" note="optional">
        <Select name="project_id">
          <option value="">No project</option>
          {projects.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Repository access" note="needs a project">
        <Select name="access">
          <option value="none">None</option>
          <option value="read">Read</option>
          <option value="write">Write: push the work to a new branch</option>
        </Select>
      </Field>
      <Checkbox name="ask_first" label="Show me a plan before changing anything" />
      <p className="text-sm text-muted-foreground">Do not put passwords or keys in the text.</p>
    </ActionDialog>
  );
}
