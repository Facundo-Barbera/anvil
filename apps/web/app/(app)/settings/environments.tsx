import type { LucideIcon } from "lucide-react";
import { Disclosure } from "@anvil/ui/disclosure";
import { Item, ItemList } from "@anvil/ui/item-list";
import { StatusBadge } from "@anvil/ui/status-badge";
import { Box, CircleCheck, Circle, CircleX, FolderGit2, LoaderCircle } from "lucide-react";
import type { Project } from "@/lib/delegation/sources";
import type { ProjectEnvironment } from "@anvil/server/environments";
import { When } from "../threads/when";

type Shown = { icon: LucideIcon; tone?: "problem" | "closed"; label: string; about: string };

const shown = {
  none: { icon: Circle, tone: "closed", label: "Standard machine", about: "Its machines have what every machine of anvil has. The file .anvil/environment.yml can add to it." },
  waiting: { icon: Box, tone: "closed", label: "No image yet", about: "Each new machine installs the environment itself. The next thread starts an image." },
  building: { icon: LoaderCircle, label: "Making an image", about: "Until it is ready, each new machine installs the environment itself." },
  ready: { icon: CircleCheck, label: "Image ready", about: "New machines start with the environment installed." },
  failed: { icon: CircleX, tone: "problem", label: "Did not install", about: "Threads work without a part of it. The first thread that starts an hour later tries again, and so does a change of the file." },
} satisfies Record<string, Shown>;

function Environment({ project, environment }: { project: Project; environment?: ProjectEnvironment }) {
  const state = environment ? (environment.state ?? "waiting") : "none";
  const { icon, tone, label, about }: Shown = shown[state];
  const at = environment?.ended_at ?? environment?.started_at;
  return (
    <Item icon={FolderGit2} title={project.name} action={<StatusBadge icon={icon} tone={tone} busy={state === "building"}>{label}</StatusBadge>}>
      <p className="text-sm text-muted-foreground">
        {about}
        {at && <> Since <When at={at} show="clock" />.</>}
      </p>
      {state === "failed" && environment?.log && (
        <Disclosure title="End of the log">
          <pre className="max-h-60 overflow-auto rounded-md bg-muted px-3 py-2 text-xs whitespace-pre-wrap wrap-anywhere">{environment.log}</pre>
        </Disclosure>
      )}
    </Item>
  );
}

export function Environments({ projects, environments }: { projects: Project[]; environments: ProjectEnvironment[] }) {
  const withCode = projects.filter(({ repository }) => repository);
  if (!withCode.length) return null;
  return (
    <section className="grid gap-1 pt-2">
      <h2>Environments</h2>
      <ItemList>
        {withCode.map((project) => (
          <Environment
            key={project.id}
            project={project}
            environment={environments.find(({ repository }) => repository === project.repository?.toLowerCase())}
          />
        ))}
      </ItemList>
    </section>
  );
}
