"use client";

import { SidebarRow } from "@anvil/ui/sidebar";
import { ChevronRight } from "lucide-react";
import { AppLink } from "../going";
import { sections } from "./sections";

// The sidebar lists these where there is one. On a phone the page itself does.
export function SectionList() {
  return (
    <nav aria-label="Sections of Settings" className="grid divide-y desk:hidden">
      {sections.slice(1).map(({ href, label, icon }) => (
        <SidebarRow key={href} link={AppLink} href={href} label={label} icon={icon} active={false} end={<ChevronRight aria-hidden className="size-4" />} />
      ))}
    </nav>
  );
}
