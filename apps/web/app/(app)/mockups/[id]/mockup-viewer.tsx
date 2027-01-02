"use client";

import { Button } from "@anvil/ui/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@anvil/ui/components/ui/toggle-group";
import { ExternalLink, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ActionDialog } from "../../action-dialog";
import { AppLink } from "../../going";
import { removeMockup } from "../actions";
import { MockupFrame } from "../mockup-frame";
import { views, type View } from "../views";

type Props = {
  mockup: { id: string; title: string; latest: number };
  shown: { id: string; version: number; src: string };
  versions: number[];
  // Every mockup of its group, and this one among them.
  proposals: { id: string; title: string }[];
  view: View;
};

const addressOf = (id: string, view: View, version?: number) => {
  const asked = new URLSearchParams({ ...(version && { version: String(version) }), ...(view === "phone" && { view }) });
  return `/mockups/${id}${asked.size ? `?${asked}` : ""}`;
};

export function MockupViewer({ mockup, shown, versions, proposals, view: first }: Props) {
  const router = useRouter();
  const [view, setView] = useState(first);
  const versionOf = (version: number) => (version === mockup.latest ? undefined : version);

  // The size is in the address for a link, and changing it does not start the mockup again.
  const show = (next: View) => {
    setView(next);
    window.history.replaceState(null, "", addressOf(mockup.id, next, versionOf(shown.version)));
  };

  return (
    <div data-wide className="grid gap-4 *:min-w-0">
      {proposals.length > 1 && (
        <nav aria-label="Proposal" className="flex flex-wrap items-center gap-1">
          <span className="pr-2 text-sm text-muted-foreground">Proposals</span>
          {proposals.map(({ id, title }) => (
            <Button key={id} variant={id === mockup.id ? "secondary" : "ghost"} className="min-w-0 shrink" render={<AppLink href={addressOf(id, view)} aria-current={id === mockup.id ? "page" : undefined} />}>
              <span className="truncate">{title}</span>
            </Button>
          ))}
        </nav>
      )}
      {versions.length > 1 && (
        <nav aria-label="Version" className="flex flex-wrap gap-1">
          {versions.map((version) => (
            <Button key={version} variant={version === shown.version ? "secondary" : "ghost"} render={<AppLink href={addressOf(mockup.id, view, versionOf(version))} aria-current={version === shown.version ? "page" : undefined} />}>
              Version {version}
            </Button>
          ))}
        </nav>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup aria-label="Size of the screen" deselectable={false} value={[view]} onValueChange={([next]) => show(next as View)}>
          {Object.entries(views).map(([name, { label, icon: Icon, width }]) => (
            <ToggleGroupItem key={name} value={name}>
              <Icon aria-hidden />
              {label} ({width}px)
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <Button variant="ghost" render={<a href={shown.src} target="_blank" rel="noreferrer" />}>
          <ExternalLink aria-hidden />
          Open alone
        </Button>
        <ActionDialog
          trigger="Delete"
          icon={<Trash2 aria-hidden />}
          about={mockup.title}
          title={`Delete ${mockup.title}?`}
          description={`${versions.length === 1 ? "Its only version goes" : `All ${versions.length} versions go`} for good, with their files.`}
          action={async () => {
            const result = await removeMockup(mockup.id);
            if (!result.error) router.replace("/mockups");
            return result;
          }}
        />
      </div>
      <MockupFrame key={shown.id} src={shown.src} title={`${mockup.title}, version ${shown.version}`} view={view} />
    </div>
  );
}
