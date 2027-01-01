"use client";

import { Check, ChevronDown, type LucideIcon } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useState, type ReactNode } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import { menuContent, menuItem, menuLine } from "./menu";

export type Option = { value: string; label: string; note?: ReactNode };

type ChoiceProps = {
  label: string;
  options: Option[];
  value?: string;
  onChange?: (value: string) => void;
  // The name of the value in a form.
  name?: string;
  // Replaces the chosen option on the button.
  trigger?: ReactNode;
  className?: string;
  // More to do at the end of the menu.
  action?: { label: string; icon: LucideIcon; onSelect: () => void };
};

export function Choice({ label, options, value, onChange, name, trigger, className, action }: ChoiceProps) {
  const [own, setOwn] = useState(options[0]?.value ?? "");
  const current = value ?? own;
  const chosen = options.find((option) => option.value === current);
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button variant={name ? "soft" : "ghost"} aria-label={`${label}: ${chosen?.label ?? "none"}`} className={cn("min-w-0 shrink", className)}>
          {trigger ?? <span className="truncate">{chosen?.label}</span>}
          <ChevronDown aria-hidden className={cn("size-3!", name && "ml-auto")} />
        </Button>
      </DropdownMenu.Trigger>
      {name && <input type="hidden" name={name} value={current} />}
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className={menuContent}
        >
          <DropdownMenu.RadioGroup
            value={current}
            onValueChange={(next) => {
              setOwn(next);
              onChange?.(next);
            }}
          >
            {options.map((option) => (
              <DropdownMenu.RadioItem key={option.value} value={option.value} textValue={option.label} className={menuItem}>
                <span className="size-4 shrink-0">
                  <DropdownMenu.ItemIndicator>
                    <Check aria-hidden />
                  </DropdownMenu.ItemIndicator>
                </span>
                <span className="min-w-0 wrap-anywhere">{option.label}</span>
                {option.note && <span className="ml-auto pl-4 text-xs text-muted-foreground">{option.note}</span>}
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
          {action && (
            <>
              <DropdownMenu.Separator className={menuLine} />
              <DropdownMenu.Item onSelect={action.onSelect} className={menuItem}>
                <action.icon aria-hidden />
                {action.label}
              </DropdownMenu.Item>
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
