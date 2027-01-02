"use client";

import { Ban, Check, ChevronDown, type LucideIcon } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import type { ReactNode } from "react";
import { Button } from "./button";
import type { Option } from "./choice";
import { cn } from "./cn";
import { menuContent, menuItem, menuLine } from "./menu";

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

const mark = (
  <span className="size-4 shrink-0">
    <DropdownMenu.ItemIndicator>
      <Check aria-hidden />
    </DropdownMenu.ItemIndicator>
  </span>
);

const heading = "px-2 pt-2 pb-1 text-xs text-muted-foreground";
// Several things are chosen in one visit, so the menu stays open.
const stay = (event: Event) => event.preventDefault();

// Some choices that belong together, behind one button.
export function ChoicesMenu({ label, shown, groups, toggle, note, trigger, className, action }: ChoicesMenuProps) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button variant="ghost" aria-label={`${label}: ${shown}`} className={cn("min-w-0 shrink", className)}>
          {trigger ?? <span className="truncate">{shown}</span>}
          <ChevronDown aria-hidden className="size-3!" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="start" sideOffset={4} collisionPadding={8} className={cn(menuContent, "w-100")}>
          {action && (
            <>
              <DropdownMenu.Item onSelect={action.onSelect} className={menuItem}>
                <action.icon aria-hidden />
                {action.label}
              </DropdownMenu.Item>
              <DropdownMenu.Separator className={menuLine} />
            </>
          )}
          {groups.map(({ label: name, value, options, onChange }) => (
            <DropdownMenu.RadioGroup key={name} value={value} onValueChange={onChange} aria-label={name}>
              <DropdownMenu.Label className={heading}>{name}</DropdownMenu.Label>
              {options.map((option) => (
                <DropdownMenu.RadioItem key={option.value} value={option.value} textValue={option.label} onSelect={stay} className={menuItem}>
                  {mark}
                  <span>{option.label}</span>
                  {option.note && <span className="ml-auto pl-4 text-right text-xs text-muted-foreground">{option.note}</span>}
                </DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
          ))}
          {toggle && (
            <>
              <DropdownMenu.Separator className={menuLine} />
              <DropdownMenu.CheckboxItem
                checked={toggle.on}
                onCheckedChange={toggle.onChange}
                disabled={!toggle.onChange}
                textValue={toggle.label}
                onSelect={stay}
                className={cn(menuItem, "items-start data-disabled:cursor-default data-disabled:text-muted-foreground")}
              >
                {toggle.onChange ? mark : <Ban aria-hidden className="size-4 shrink-0" />}
                <span className="grid gap-0.5">
                  {toggle.label}
                  <span className="text-xs text-muted-foreground">{toggle.note}</span>
                </span>
              </DropdownMenu.CheckboxItem>
            </>
          )}
          <DropdownMenu.Separator className={menuLine} />
          <p className="px-2 py-1 text-xs text-muted-foreground">{note}</p>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
