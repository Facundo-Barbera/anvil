import { Card, CardHeader, CardTitle } from "@anvil/ui/card";
import { Disclosure } from "@anvil/ui/disclosure";
import { Input } from "@anvil/ui/components/ui/input";
import { Field } from "@anvil/ui/field";
import { Item, ItemList } from "@anvil/ui/item-list";
import { Bot, FolderGit2 } from "lucide-react";
import Link from "next/link";
import type { Project } from "@/lib/delegation/sources";
import type { Named } from "@anvil/server/threads/types";
import type { WriteGrant } from "@anvil/server/github/write-grants";
import { botLabel } from "@anvil/server/tokens/bot-name";
import { When } from "../threads/when";
import { AccessSwitch } from "./access-switch";
import { deliverToDefault, grantWriteAccess, revokeWriteAccess } from "./actions";

type Granted = { bot: Named; grant?: WriteGrant };

// Who can write to it issues tokens for other bots too. private.administers_anvil of the database names the same one.
const ANVIL = "facundo-barbera/anvil";

const list = new Intl.ListFormat("en-GB");

function BotAccess({ project, access }: { project: Project; access: Granted[] }) {
  return (
    <ItemList>
      {access.map(({ bot, grant }) => {
        const name = botLabel(bot.name);
        return (
          <Item
            key={bot.id}
            icon={Bot}
            title={name}
            action={
              <AccessSwitch
                on={grant !== undefined}
                state={grant ? <>Write: On since <When at={grant.granted_at} show="day" /></> : "Write: Off"}
                about={`${name} on ${project.name}`}
                title={`Let ${name} write to ${project.name}`}
                description={`Its threads will be able to push branches and open pull requests in ${project.repository}, and it will be able to issue bot tokens for this project. This is recorded in the audit log.`}
                turnOn={grantWriteAccess.bind(null, project.id, bot.id)}
                turnOff={revokeWriteAccess.bind(null, grant?.id ?? "")}
              >
                <Field label="Last day" note="optional">
                  <Input type="date" name="until" />
                </Field>
              </AccessSwitch>
            }
          >
            <p className="text-sm text-muted-foreground">
              {bot.name}
              {grant && (grant.expires_at ? <>, ends <When at={grant.expires_at} show="day" /></> : ", no end date")}
            </p>
          </Item>
        );
      })}
    </ItemList>
  );
}

function MainBranch({ project: { id, name, repository, deliver_to_default: allowed } }: { project: Project }) {
  return (
    <section className="grid justify-items-start gap-1">
      <h3>Pushing straight to main</h3>
      <p className="text-sm text-muted-foreground">
        {allowed
          ? "A thread that is asked to can push to the main branch, without a pull request."
          : "Threads push to other branches. Their work reaches the main branch with a pull request."} This is the same for everybody in anvil who works on this repository, and whoever can push to it can change it.
      </p>
      <AccessSwitch
        on={allowed}
        state={`Straight to main: ${allowed ? "On" : "Off"}`}
        about={name}
        title={`Let threads push straight to main in ${name}`}
        description={`Threads that can write to ${repository} will be able to push to its main branch without a pull request, when whoever starts them asks for it. It applies to everybody in anvil who works on that repository. This is recorded in the audit log.`}
        turnOn={deliverToDefault.bind(null, id, true)}
        turnOff={deliverToDefault.bind(null, id, false)}
      />
    </section>
  );
}

function TokenIssuers({ writers, admins }: { writers: Named[]; admins: Named[] }) {
  const names = (bots: Named[]) => list.format(bots.map(({ name }) => botLabel(name)));
  const others = admins.filter(({ id }) => !writers.some((writer) => writer.id === id));
  return (
    <section className="grid gap-1">
      <h3>Who can issue bot tokens</h3>
      <p className="text-sm text-muted-foreground">
        {writers.length > 0 && <>{names(writers)}, because write access includes it. </>}
        {others.length > 0 && (
          <>{names(others)}, because of write access to anvil, but only for bots that can already use this project. </>
        )}
        {writers.length + others.length > 0 ? "Each needs a working token that reaches this project. You can too." : "Only you."}
      </p>
      <Link href="/settings/tokens" className="target justify-self-start text-sm">Bots and tokens</Link>
    </section>
  );
}

function ProjectCard({ project, access, admins }: { project: Project; access: Granted[]; admins: Named[] }) {
  const on = access.filter(({ grant }) => grant);
  const off = access.filter(({ grant }) => !grant);
  return (
    <Card aria-label={project.name}>
      <CardHeader>
        <CardTitle>
          <FolderGit2 aria-hidden />
          {project.name}
        </CardTitle>
        <span className="text-sm text-muted-foreground wrap-anywhere">{project.repository ?? "No repository"}</span>
      </CardHeader>
      {project.repository ? (
        <div className="grid items-start gap-x-10 gap-y-6 *:min-w-0 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <section>
            <h3>Bots that can write</h3>
            {on.length > 0 ? (
              <BotAccess project={project} access={on} />
            ) : (
              <p className="py-2 text-sm text-muted-foreground">No bot can write here.</p>
            )}
            {off.length > 0 && (
              <Disclosure title={`${off.length} ${off.length === 1 ? "bot" : "bots"} without write access`}>
                <BotAccess project={project} access={off} />
              </Disclosure>
            )}
          </section>
          <div className="grid gap-6">
            <MainBranch project={project} />
            <TokenIssuers writers={on.map(({ bot }) => bot)} admins={admins} />
          </div>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">Bots can only write to a project with a repository.</p>
      )}
    </Card>
  );
}

export function WriteAccess({ bots, projects, grants }: { bots: Named[]; projects: Project[]; grants: WriteGrant[] }) {
  const anvil = projects.find(({ repository }) => repository?.toLowerCase() === ANVIL);
  const admins = bots.filter(({ id }) => grants.some((item) => item.project_id === anvil?.id && item.client_id === id));
  return projects.map((project) => (
    <ProjectCard
      key={project.id}
      project={project}
      admins={admins}
      access={bots.map((bot) => ({
        bot,
        grant: grants.find((item) => item.project_id === project.id && item.client_id === bot.id),
      }))}
    />
  ));
}
