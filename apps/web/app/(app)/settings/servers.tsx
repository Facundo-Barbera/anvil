import { serverPages, type StoredSetup } from "@anvil/protocol";
import { Button } from "@anvil/ui/components/ui/button";
import { Disclosure } from "@anvil/ui/disclosure";
import { EmptyState } from "@anvil/ui/empty-state";
import { Input } from "@anvil/ui/components/ui/input";
import { Field } from "@anvil/ui/field";
import { Item, ItemList } from "@anvil/ui/item-list";
import { StatusBadge } from "@anvil/ui/status-badge";
import { Box, Circle, CircleCheck, CircleStop, CircleX, ExternalLink, FolderGit2, LoaderCircle, Play, type LucideIcon } from "lucide-react";
import { serversOf, serverSwitch, type ProjectServer } from "@anvil/server/servers";
import { serverSetups } from "@anvil/server/setups";
import { setupOfServer } from "@anvil/server/setup";
import { ActionButton } from "../action-button";
import { ActionDialog } from "../action-dialog";
import { SetupProgress, SetupSummary } from "../setup-progress";
import { When } from "../threads/when";
import { startServer, stopServer } from "./actions";
import { Follow } from "./follow";
import { ServerSwitch } from "./server-switch";

type Shown = { icon: LucideIcon; tone?: "problem" | "closed"; busy?: boolean; label: string; about: string };

const shown = {
  none: { icon: Circle, tone: "closed", label: "Not started", about: "Start it to get its address." },
  unasked: { icon: Circle, tone: "closed", label: "On thread machines", about: "Its file does not ask for Fargate any more." },
  off: { icon: Circle, tone: "closed", label: "On thread machines", about: "Its file asks for Fargate, which is off. So its dev server runs on the machine of each thread, and has no address of its own." },
  building: { icon: Box, busy: true, label: "Making its container", about: "This takes some minutes, once for each version of its environment. Then it starts by itself." },
  starting: { icon: LoaderCircle, busy: true, label: "Starting", about: "It gets the code, installs the dependencies and starts." },
  address: { icon: LoaderCircle, busy: true, label: "Waiting for its address", about: "The first address of a project takes some minutes until it works everywhere." },
  running: { icon: CircleCheck, label: "Running", about: "Only you can open it. It stops after 10 minutes without use." },
  stopped: { icon: CircleStop, tone: "closed", label: "Stopped", about: "For 4 hours it starts again with its files. After that it begins from the branch." },
  failed: { icon: CircleX, tone: "problem", label: "Failed", about: "Start it again when the reason is gone." },
} satisfies Record<string, Shown>;

function stateOf({ state, wanted, address_ready }: ProjectServer, on: boolean): keyof typeof shown {
  if (state === "running") return address_ready ? "running" : "address";
  if (state === "building" || state === "starting") return state;
  if (!wanted) return "unasked";
  return on ? (state ?? "none") : "off";
}

function Start({ server }: { server: ProjectServer }) {
  return (
    <ActionDialog
      trigger="Start"
      about={server.project}
      icon={<Play aria-hidden />}
      title={`Start the dev server of ${server.project}`}
      description="anvil reads .anvil/environment.yml of the default branch and runs the branch you name."
      action={startServer.bind(null, server.project_id)}
    >
      <Field label="Branch" note="empty for the default branch">
        <Input name="branch" maxLength={200} defaultValue={server.branch ?? ""} autoComplete="off" autoCapitalize="none" spellCheck={false} />
      </Field>
    </ActionDialog>
  );
}

function ProjectItem({ server, setup: stored, on }: { server: ProjectServer; setup?: StoredSetup; on: boolean }) {
  const { project_id, project, branch, log, updated_at } = server;
  const state = stateOf(server, on);
  const { icon, tone, busy, label, about }: Shown = shown[state];
  const setup = stored && setupOfServer(stored, server);
  const isOn = Boolean(busy) || state === "running";
  return (
    <Item icon={FolderGit2} title={project} action={<StatusBadge icon={icon} tone={tone} busy={busy && icon === LoaderCircle}>{label}</StatusBadge>}>
      <p className="text-sm text-muted-foreground">
        {about}
        {branch && updated_at && (isOn || state === "stopped" || state === "failed") && (
          <> Branch <code>{branch}</code>, since <When at={updated_at} show="clock" />.</>
        )}
      </p>
      {setup && (setup.state === "running" ? <SetupProgress setup={setup} /> : <SetupSummary setup={setup} />)}
      {state === "failed" && log && (
        <Disclosure title="What it said last">
          <pre className="max-h-60 overflow-auto rounded-md bg-muted px-3 py-2 text-xs whitespace-pre-wrap wrap-anywhere">{log}</pre>
        </Disclosure>
      )}
      <div className="flex flex-wrap gap-2 pt-1 empty:hidden">
        {state === "running" && (
          <Button render={<a href={`${serverPages.open}?project=${project_id}`} target="_blank" rel="noreferrer" aria-label={`Open: ${project}`} />}>
            <ExternalLink aria-hidden />
            Open
          </Button>
        )}
        {isOn && <ActionButton label="Stop" about={project} icon={<CircleStop aria-hidden />} action={stopServer.bind(null, project_id)} />}
        {(state === "none" || state === "stopped" || state === "failed") && <Start server={server} />}
      </div>
    </Item>
  );
}

export async function Servers({ personId }: { personId: string }) {
  const [servers, { on, canSwitch }, setups] = await Promise.all([serversOf(personId), serverSwitch(personId), serverSetups(personId)]);
  const changing = servers.some((server) => ["building", "starting", "address"].includes(stateOf(server, on)));
  return (
    <>
      <div className="grid max-w-[72ch] gap-2 text-sm text-muted-foreground">
        <p>
          A project whose <code>.anvil/environment.yml</code> has <code>on: fargate</code> under <code>dev</code> can have its dev server in a
          container of its own, with an address that only you can open. It costs money while it is on.
        </p>
        <p>Docker does not run there. A project that needs it keeps its dev server on the machine of a thread.</p>
      </div>
      {canSwitch ? (
        <ServerSwitch on={on} />
      ) : (
        !on && <p className="text-sm">Fargate is off for everybody. Only the admin of anvil can turn it on.</p>
      )}
      {changing && <Follow />}
      {servers.length ? (
        <ItemList>
          {servers.map((server) => (
            <ProjectItem key={server.project_id} server={server} setup={setups.get(server.project_id)} on={on} />
          ))}
        </ItemList>
      ) : (
        <EmptyState
          title="No project asks for it"
          description="Add on: fargate to its environment file. The project shows here after its next thread starts, because anvil reads the file then."
        />
      )}
    </>
  );
}
