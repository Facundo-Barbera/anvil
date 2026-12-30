"use client";

import { Ellipsis, type LucideIcon } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { Button } from "./button";
import { cn } from "./cn";

type MenuItem = { label: string; icon: LucideIcon; note?: string; onSelect: () => void };

export const menuItem =
  "flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-sm outline-none select-none data-highlighted:bg-tint-strong touch:min-h-11 [&_svg]:size-4 [&_svg]:shrink-0";
export const menuContent =
  "z-50 max-h-(--radix-dropdown-menu-content-available-height) max-w-[calc(100vw-1rem)] min-w-(--radix-dropdown-menu-trigger-width) overflow-y-auto rounded-lg bg-card p-1 text-card-foreground shadow-floating";
export const menuLine = "mx-2 my-1 h-px bg-hairline";

function Items({ groups }: { groups: () => MenuItem[][] }) {
  return groups().map((items, index) => (
    <DropdownMenu.Group key={index}>
      {index > 0 && <DropdownMenu.Separator className={menuLine} />}
      {items.map(({ label, icon: Icon, note, onSelect }) => (
        <DropdownMenu.Item key={label} onSelect={onSelect} className={menuItem}>
          <Icon aria-hidden />
          {label}
          {note && <span className="ml-auto pl-4 text-xs text-muted-foreground">{note}</span>}
        </DropdownMenu.Item>
      ))}
    </DropdownMenu.Group>
  ));
}

// What can be done with one thing. The groups are asked for when it opens.
export function Menu({ label, groups, className }: { label: string; groups: () => MenuItem[][]; className?: string }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button variant="ghost" aria-label={label} className={cn("touch:min-w-11", className)}>
          <Ellipsis aria-hidden />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} collisionPadding={8} className={menuContent}>
          <Items groups={groups} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
