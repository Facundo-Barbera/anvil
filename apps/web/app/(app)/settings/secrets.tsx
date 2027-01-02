import { shortestHidden } from "@anvil/protocol";
import { Choice } from "@anvil/ui/choice";
import { DataTable } from "@anvil/ui/data-table";
import { EmptyState } from "@anvil/ui/empty-state";
import { Input } from "@anvil/ui/components/ui/input";
import { Textarea } from "@anvil/ui/components/ui/textarea";
import { Field } from "@anvil/ui/field";
import { Notice } from "@anvil/ui/notice";
import { KeyRound, Plus, Trash2 } from "lucide-react";
import { directory } from "@/lib/delegation/sources";
import type { Named } from "@anvil/server/threads/types";
import { listSecrets, missingSecrets } from "@anvil/server/secrets";
import { ActionDialog } from "../action-dialog";
import { When } from "../threads/when";
import { addSecretTo, removeSecretOf, replaceSecretOf } from "./actions";

const EVERY = "Every project";

function ValueField() {
  return (
    <>
      <Field label="Value" note="required">
        <Textarea data-agent-secret name="value" autoComplete="off" autoCapitalize="none" spellCheck={false} className="font-mono" required />
      </Field>
      <p className="text-sm text-muted-foreground">
        anvil stores it in AWS and never shows it again. A value under {shortestHidden} characters is not hidden in what threads show.
      </p>
    </>
  );
}

type AddProps = { projects: Named[]; primary?: boolean };

function AddSecret({ projects, primary }: AddProps) {
  return (
    <ActionDialog
      trigger="Add secret"
      icon={<Plus aria-hidden />}
      primary={primary}
      title="Add a secret"
      confirm="Store secret"
      action={addSecretTo.bind(null, undefined)}
    >
      <Field label="Name" note="required">
        <Input name="name" maxLength={100} placeholder="STRIPE_TOKEN" autoComplete="off" autoCapitalize="none" spellCheck={false} required />
      </Field>
      <Field label="For">
        <Choice label="For" name="project" options={[{ value: "", label: EVERY }, ...projects.map(({ id, name }) => ({ value: id, label: name }))]} />
      </Field>
      <ValueField />
    </ActionDialog>
  );
}

export async function Secrets({ ownerId }: { ownerId: string }) {
  const [secrets, missing, projects] = await Promise.all([listSecrets(ownerId), missingSecrets(ownerId), directory.projects()]);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm text-muted-foreground">
        <p className="max-w-[72ch]">
          Every command of your threads gets them as environment variables, and nobody else does. One of a project wins over one for every
          project. A change counts from the next turn. anvil hides the values in what it shows and does not deliver a commit that has one, but
          the agent can read them.
        </p>
        {secrets.length > 0 && <AddSecret projects={projects} />}
      </div>
      {missing.length > 0 && (
        <section className="grid gap-3">
          <h2>Not stored yet</h2>
          <p className="text-sm text-muted-foreground">The .anvil/environment.yml of these projects asks for them.</p>
          <DataTable
            label="Secrets not stored yet"
            stacked
            rows={missing}
            rowKey={({ project_id, name }) => `${project_id} ${name}`}
            columns={[
              { header: "Name", onSmall: "title", cell: ({ name }) => <code>{name}</code> },
              { header: "For", cell: ({ project }) => project },
              {
                header: "Change",
                cell: ({ project_id, project, name }) => (
                  <ActionDialog
                    trigger="Store"
                    about={`${name} for ${project}`}
                    icon={<KeyRound aria-hidden />}
                    title={`Store ${name} for ${project}`}
                    confirm="Store secret"
                    action={addSecretTo.bind(null, { name, project_id })}
                  >
                    <ValueField />
                  </ActionDialog>
                ),
              },
            ]}
          />
        </section>
      )}
      {secrets.length > 0 ? (
        <DataTable
          label="Secrets"
          stacked
          rows={secrets}
          rowKey={({ id }) => id}
          columns={[
            {
              header: "Name",
              onSmall: "title",
              cell: ({ name, too_short }) => (
                <div className="grid justify-items-start gap-2">
                  <code>{name}</code>
                  {too_short && <Notice kind="warning" title={`Under ${shortestHidden} characters, so its value is not hidden`} />}
                </div>
              ),
            },
            { header: "For", cell: ({ project }) => project?.name ?? EVERY },
            { header: "Stored", cell: ({ updated_at }) => <When at={updated_at} /> },
            {
              header: "Change",
              cell: ({ id, name, project }) => {
                const about = `${name} for ${project?.name ?? "every project"}`;
                return (
                  <div className="flex flex-wrap gap-2">
                    <ActionDialog
                      trigger="Replace"
                      about={about}
                      icon={<KeyRound aria-hidden />}
                      title={`Replace ${about}`}
                      description="Work that is running keeps the old value until its turn ends."
                      confirm="Store secret"
                      action={replaceSecretOf.bind(null, id)}
                    >
                      <ValueField />
                    </ActionDialog>
                    <ActionDialog
                      trigger="Delete"
                      about={about}
                      icon={<Trash2 aria-hidden />}
                      title={`Delete ${about}?`}
                      description="Threads work without it from their next turn on. It stays valid where it came from."
                      cancel="Keep secret"
                      action={removeSecretOf.bind(null, id)}
                    />
                  </div>
                );
              },
            },
          ]}
        />
      ) : (
        <EmptyState title="No secrets yet" description="Add one, such as the key of an API, and the commands of your threads have it.">
          <AddSecret projects={projects} primary />
        </EmptyState>
      )}
    </>
  );
}
