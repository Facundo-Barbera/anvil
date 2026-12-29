import { Checkbox, Field, Select, Textarea } from "@anvil/ui/field";
import { Plus } from "lucide-react";
import type { Project } from "@/lib/contracts/pr7";
import type { ThreadAccess } from "@/lib/threads/types";
import { ActionDialog, type ActionResult } from "../action-dialog";
import type { MachineAction } from "./types";

type Props = { projects: Project[]; onAction: (action: MachineAction) => Promise<ActionResult> };

export function LaunchDialog({ projects, onAction }: Props) {
  return (
    <ActionDialog
      trigger="Launch machine"
      icon={<Plus aria-hidden />}
      primary
      title="Launch a machine"
      description="Each machine works on one thread, so give it a task. The project decides the type of machine."
      action={(form) =>
        onAction({
          action: "launch",
          prompt: String(form.get("prompt")),
          project_id: String(form.get("project")) || undefined,
          access: form.get("access") as ThreadAccess,
          ask_first: form.has("ask"),
        })
      }
    >
      <Field label="What result do you want?" note="required">
        <Textarea name="prompt" required />
      </Field>
      <Field label="Project" note="optional">
        <Select name="project">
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
          <option value="write">Write</option>
        </Select>
      </Field>
      <Checkbox name="ask" label="Show me a plan before changing anything" />
      <p className="text-sm text-muted-foreground">Do not put passwords or keys in the text.</p>
    </ActionDialog>
  );
}
