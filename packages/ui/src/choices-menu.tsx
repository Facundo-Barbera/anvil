"use client";

import { Ban, ChevronDown, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "./components/ui/button";
import type { Option } from "./choice";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./components/ui/dropdown-menu";
import { cn } from "./lib/utils";

export type Choices = {
  // What is chosen, in words.
  shown: string;
  groups: { label: string; value: string; options: Option[]; onChange: (value: string) => void }[];
  // Without onChange it cannot be turned on, and the note says why.
  toggle?: { label: string; note: string; on: boolean; onChange?: (on: boolean) => void };
  note: string;
};

type ChoicesMenuProps = Choices & {
  label: string;
  // Replaces what is chosen on the button.
  trigger?: ReactNode;
  className?: string;
  // More to do at the start of the menu, where it shows without scrolling.
  action?: { label: string; icon: LucideIcon; onSelect: () => void };
};

// Some choices that belong together, behind one button. Several are made in one visit, so the menu stays open.
export function ChoicesMenu({ label, shown, groups, toggle, note, trigger, className, action }: ChoicesMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" aria-label={`${label}: ${shown}`} className={cn("min-w-0 shrink", className)} />}>
        {trigger ?? <span className="truncate">{shown}</span>}
        <ChevronDown aria-hidden className="size-3" />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-100">
        {action && (
          <>
            <DropdownMenuItem onSelect={() => action.onSelect()}>
              <action.icon aria-hidden />
              {action.label}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        {groups.map(({ label: name, value, options, onChange }) => (
          <DropdownMenuRadioGroup key={name} name={name} value={value} onValueChange={(next) => onChange(next)}>
            <DropdownMenuLabel>{name}</DropdownMenuLabel>
            {options.map((option) => (
              <DropdownMenuRadioItem key={option.value} value={option.value} label={option.label}>
                <span>{option.label}</span>
                {option.note && <span className="ml-auto pl-4 text-right text-xs text-muted-foreground">{option.note}</span>}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        ))}
        {toggle && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem
              value={toggle.label}
              checked={toggle.on}
              onCheckedChange={(on) => toggle.onChange?.(on)}
              disabled={!toggle.onChange}
              label={toggle.label}
              mark={!toggle.onChange && <Ban aria-hidden />}
              className="items-start"
            >
              <span className="grid gap-0.5">
                {toggle.label}
                <span className="text-xs text-muted-foreground">{toggle.note}</span>
              </span>
            </DropdownMenuCheckboxItem>
          </>
        )}
        <DropdownMenuSeparator />
        <p className="px-2 py-1 text-xs text-muted-foreground">{note}</p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
