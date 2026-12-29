import { Icon } from "@/app/icons";
import { Tag } from "@/app/tag";
import styles from "@/app/(app)/threads/review.module.css";
import { When } from "@/app/(app)/threads/when";
import type { Named } from "@/lib/contracts/pr7";
import type { RepositoryProject, WriteGrant } from "@/lib/github/write-grants";
import { revokeWriteAccess } from "./write-actions";
import { GrantWriteForm } from "./write-form";

type Props = { bots: Named[]; projects: RepositoryProject[]; grants: WriteGrant[] };

function BotAccess({ bot, project, grant }: { bot: Named; project: RepositoryProject; grant?: WriteGrant }) {
  return (
    <li>
      <div>
        <strong>{bot.name}</strong>
        {grant && (
          <>
            <p className="soft">
              Since <When at={grant.granted_at} />
              {grant.expires_at ? (
                <>
                  . Ends <When at={grant.expires_at} />
                </>
              ) : (
                ". No end date"
              )}
            </p>
            <p className={styles.hash}>Write grant {grant.id}</p>
          </>
        )}
      </div>
      {grant ? <Tag icon="check">Write: on</Tag> : <Tag icon="stopped" tone="closed">Write: off</Tag>}
      {grant ? (
        <form action={revokeWriteAccess}>
          <input type="hidden" name="id" value={grant.id} />
          <button type="submit" aria-label={`Turn off write access for ${bot.name} on ${project.name}`}>
            <Icon name="stopped" />
            Turn off
          </button>
        </form>
      ) : (
        <GrantWriteForm bot={bot} project={project} />
      )}
    </li>
  );
}

export function WriteAccess({ bots, projects, grants }: Props) {
  if (bots.length === 0 || projects.length === 0) {
    return <p className="soft">You need at least one bot and one project with a repository first.</p>;
  }
  return projects.map((project) => (
    <div key={project.id} className={styles.section}>
      <h3 className={styles.subject}>{project.name}</h3>
      <p className="soft">{project.repository}</p>
      <ul className={styles.list}>
        {bots.map((bot) => (
          <BotAccess
            key={bot.id}
            bot={bot}
            project={project}
            grant={grants.find((item) => item.project_id === project.id && item.client_id === bot.id)}
          />
        ))}
      </ul>
    </div>
  ));
}
