import { DataTable } from "@anvil/ui/data-table";
import { Field, Input } from "@anvil/ui/field";
import { StatusBadge } from "@anvil/ui/status-badge";
import { Ban, CircleCheck, KeyRound } from "lucide-react";
import type { Named, Project } from "@/lib/delegation/sources";
import type { WriteGrant } from "@/lib/github/write-grants";
import { ActionButton } from "../action-button";
import { ActionDialog } from "../action-dialog";
import { When } from "../threads/when";
import { deliverToDefault, grantWriteAccess, revokeWriteAccess } from "./actions";

type Props = { bots: Named[]; projects: Project[]; grants: WriteGrant[] };

function Access({ bot, project, grant }: { bot: Named; project: Project; grant?: WriteGrant }) {
  if (!project.repository) return <span className="text-sm text-muted-foreground">Needs a repository</span>;
  const about = `write access for ${bot.name} on ${project.name}`;
  return (
    <div className="grid justify-items-start gap-2">
      {grant ? (
        <>
          <StatusBadge icon={CircleCheck}>On</StatusBadge>
          <span className="text-sm text-muted-foreground">
            Since <When at={grant.granted_at} show="day" />.{" "}
            {grant.expires_at ? (
              <>
                Ends <When at={grant.expires_at} show="day" />
              </>
            ) : (
              "No end date"
            )}
          </span>
          <ActionButton
            label="Turn off"
            about={about}
            icon={<Ban aria-hidden />}
            action={revokeWriteAccess.bind(null, grant.id)}
          />
        </>
      ) : (
        <>
          <StatusBadge icon={Ban} tone="closed">Off</StatusBadge>
          <ActionDialog
            trigger="Turn on"
            about={about}
            icon={<KeyRound aria-hidden />}
            title="Turn on write access"
            description={`Threads from ${bot.name} will be able to push branches and open pull requests in ${project.repository}. This is recorded in the audit log.`}
            passkey
            action={grantWriteAccess.bind(null, project.id, bot.id)}
          >
            <Field label="Last day" note="optional">
              <Input type="date" name="until" />
            </Field>
          </ActionDialog>
        </>
      )}
    </div>
  );
}

function DefaultBranch({ project: { id, name, repository, deliver_to_default: allowed } }: { project: Project }) {
  if (!repository) return <span className="text-sm text-muted-foreground">Needs a repository</span>;
  const about = `pushes to the default branch of ${name}`;
  return (
    <div className="grid justify-items-start gap-2">
      {allowed ? (
        <>
          <StatusBadge icon={CircleCheck}>Allowed</StatusBadge>
          <ActionButton
            label="Stop"
            about={about}
            icon={<Ban aria-hidden />}
            action={deliverToDefault.bind(null, id, false)}
          />
        </>
      ) : (
        <>
          <StatusBadge icon={Ban} tone="closed">Not allowed</StatusBadge>
          <ActionDialog
            trigger="Allow"
            about={about}
            icon={<KeyRound aria-hidden />}
            title="Allow pushes to the default branch"
            description={`Threads that can write to ${repository} will be able to push to its default branch without a pull request, when whoever starts them asks for it. This is recorded in the audit log.`}
            passkey
            action={deliverToDefault.bind(null, id, true)}
          />
        </>
      )}
    </div>
  );
}

export function WriteAccess({ bots, projects, grants }: Props) {
  return (
    <DataTable
      label="Write access by project and bot"
      stacked
      rows={projects}
      rowKey={({ id }) => id}
      columns={[
        {
          header: "Project",
          onSmall: "title",
          cell: ({ name, repository }) => (
            <>
              <strong>{name}</strong>
              <p className="text-sm text-muted-foreground">{repository ?? "No repository"}</p>
            </>
          ),
        },
        { header: "Default branch", cell: (project) => <DefaultBranch project={project} /> },
        ...bots.map((bot) => ({
          header: bot.name,
          cell: (project: Project) => (
            <Access
              bot={bot}
              project={project}
              grant={grants.find((item) => item.project_id === project.id && item.client_id === bot.id)}
            />
          ),
        })),
      ]}
    />
  );
}
