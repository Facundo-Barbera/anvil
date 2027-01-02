"use client";

import { Ellipsis, type LucideIcon } from "lucide-react";
import { Button } from "./components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "./components/ui/dropdown-menu";
import { cn } from "./lib/utils";

type MenuItem = { label: string; icon: LucideIcon; note?: string; onSelect: () => void };

function Items({ groups }: { groups: () => MenuItem[][] }) {
  return groups().map((items, index) => (
    <DropdownMenuGroup key={index}>
      {index > 0 && <DropdownMenuSeparator />}
      {items.map(({ label, icon: Icon, note, onSelect }) => (
        <DropdownMenuItem key={label} label={label} onSelect={() => onSelect()}>
          <Icon aria-hidden />
          {label}
          {note && <span className="ml-auto pl-4 text-xs text-muted-foreground">{note}</span>}
        </DropdownMenuItem>
      ))}
    </DropdownMenuGroup>
  ));
}

// What can be done with one thing. The groups are asked for when it opens.
export function Menu({ label, groups, className }: { label: string; groups: () => MenuItem[][]; className?: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" aria-label={label} className={cn("touch:min-w-11", className)} />}>
        <Ellipsis aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <Items groups={groups} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
