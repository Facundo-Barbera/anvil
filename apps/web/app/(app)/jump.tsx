"use client";

import { Palette, type PaletteGroup } from "@anvil/ui/palette";
import { FolderGit2, Plus } from "lucide-react";
import { useEffect } from "react";
import type { Named } from "@/lib/delegation/sources";
import { useGoing } from "./going";
import { pages } from "./pages";
import { sections } from "./settings/sections";
import { useThreads } from "./thread-store";
import { lookOf } from "./threads/state-label";

const RECENT = 6;

type Props = { projects: Named[]; open: boolean; onOpenChange: (open: boolean) => void };

export function Jump({ projects, open, onOpenChange }: Props) {
  const { go } = useGoing();
  const { threads } = useThreads();

  useEffect(() => {
    const listen = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "k" || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      event.preventDefault();
      onOpenChange(!open);
    };
    addEventListener("keydown", listen);
    return () => removeEventListener("keydown", listen);
  }, [open, onOpenChange]);

  const page = ({ href, label, icon }: (typeof pages)[number], note?: string) => ({ id: href, label, icon, note, onSelect: () => go(href) });
  const groups: PaletteGroup[] = [
    {
      name: "Threads",
      few: RECENT,
      items: threads.map((thread) => ({
        id: thread.id,
        label: thread.title,
        icon: lookOf(thread).icon,
        note: `${thread.projectName ?? "No project"}, ${lookOf(thread).short ?? "Done"}`,
        words: `${thread.opening} ${thread.id}`,
        onSelect: () => go(`/threads/${thread.id}`),
      })),
    },
    {
      name: "Projects",
      items: projects.map(({ id, name }) => ({
        id,
        label: name,
        icon: FolderGit2,
        note: "New thread here",
        onSelect: () => go(`/threads?project=${id}`),
      })),
    },
    {
      name: "Pages",
      items: [
        page({ href: "/threads", label: "New thread", icon: Plus }),
        ...pages.map((item) => page(item)),
        ...sections.slice(1).map((item) => page(item, "Settings")),
      ],
    },
  ];
  return <Palette label="Go to a thread, project or page" open={open} onOpenChange={onOpenChange} groups={groups} />;
}
